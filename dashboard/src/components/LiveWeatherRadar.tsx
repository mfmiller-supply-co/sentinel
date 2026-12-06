import "maplibre-gl/dist/maplibre-gl.css";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Map as MapLibreMap, Marker } from "maplibre-gl";
import { AlertTriangle, Crosshair, Expand, Minus, Pause, Play, Plus, Radio, X } from "lucide-react";
import { api, type RadarFrame, type WeatherAlertItem } from "../api/client";
import { useOptionalSession } from "../auth/useSession";
import { useLocalWeather } from "../hooks/useLocalWeather";
import {
    buildGeodesicRingGeoJson,
    createHomeAvatarMarkerElement,
    enhanceDarkRadarStyle,
    ensureMapLibreWorker,
    findFirstSymbolLayerId,
    resolveRadarMapStyle,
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

function readDomTheme(): "dark" | "light" {
    if (typeof document === "undefined") return "dark";
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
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
    const activeLat = centerOverride?.latitude ?? homeLocation.latitude;
    const activeLon = centerOverride?.longitude ?? homeLocation.longitude;
    const activeLabel = centerOverride?.label ?? homeLocation.label;
    const [theme, setTheme] = useState<"dark" | "light">(readDomTheme);
    const [playing, setPlaying] = useState(true);
    const [fastSpeed, setFastSpeed] = useState(false);
    const [frameIdx, setFrameIdx] = useState<number>(-1);
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [styleRevision, setStyleRevision] = useState(0);
    const activeIdxRef = useRef(0);

    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<MapLibreMap | null>(null);
    const radarLayerIdsRef = useRef<string[]>([]);
    const homeMarkerRef = useRef<Marker | null>(null);

    useEffect(() => {
        const obs = new MutationObserver(() => setTheme(readDomTheme()));
        obs.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme"],
        });
        return () => obs.disconnect();
    }, []);

    const { data: meta, isLoading } = useQuery({
        queryKey: ["weather-radar-meta", activeLat.toFixed(3), activeLon.toFixed(3)],
        queryFn: () => api.getWeatherRadarMeta(activeLat, activeLon),
        enabled: configured || Boolean(centerOverride),
        staleTime: 2 * 60_000,
        refetchInterval: 4 * 60_000,
    });

    const frames: RadarFrame[] = useMemo(() => {
        if (!meta) return [];
        if (meta.default_source === "rainviewer" && meta.rainviewer_frames.length > 0) {
            return meta.rainviewer_frames;
        }
        return meta.nexrad_frames;
    }, [meta]);

    const safeIdx = useMemo(() => {
        if (frames.length === 0) return 0;
        if (frameIdx < 0 || frameIdx >= frames.length) return frames.length - 1;
        return frameIdx;
    }, [frameIdx, frames.length]);

    const currentFrame = frames[safeIdx];
    const resolvedZoom = initialZoom ?? (variant === "hero" ? 7.4 : variant === "card" ? 7.2 : 6.5);
    const showRangeRings = variant === "card" || variant === "hero";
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

    const themeRef = useRef<"dark" | "light">(theme);

    // Mount crisp 3x Retina MapLibre GL vector map
    useEffect(() => {
        if (!configured && !centerOverride) return;
        const el = containerRef.current;
        if (!el) return;

        ensureMapLibreWorker();
        const initialTheme = readDomTheme();
        themeRef.current = initialTheme;

        const map = new MapLibreMap({
            container: el,
            style: resolveRadarMapStyle(initialTheme),
            center: [activeLon, activeLat],
            zoom: resolvedZoom,
            minZoom: 3,
            maxZoom: 13,
            scrollZoom: false,
            attributionControl: false,
        });
        mapRef.current = map;

        map.on("style.load", () => {
            if (themeRef.current === "dark") {
                enhanceDarkRadarStyle(map);
            }
            setStyleRevision((r) => r + 1);
        });

        const ro = new ResizeObserver(() => map.resize());
        ro.observe(el);

        return () => {
            ro.disconnect();
            homeMarkerRef.current?.remove();
            homeMarkerRef.current = null;
            radarLayerIdsRef.current = [];
            mapRef.current = null;
            map.remove();
        };
    }, [activeLat, activeLon, centerOverride, configured, resolvedZoom]);

    // Sync dark/light OpenFreeMap vector theme
    const prevThemeRef = useRef<"dark" | "light">(theme);
    useEffect(() => {
        themeRef.current = theme;
        const map = mapRef.current;
        if (!map || prevThemeRef.current === theme) return;
        prevThemeRef.current = theme;
        radarLayerIdsRef.current = [];
        map.setStyle(resolveRadarMapStyle(theme));
    }, [theme]);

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
        if (!map || (!configured && !centerOverride) || styleRevision === 0 || !map.getStyle()) return;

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
                    "line-color": theme === "light" ? "rgba(30, 41, 59, 0.30)" : "rgba(226, 232, 240, 0.25)",
                    "line-width": 1,
                    "line-dasharray": [4, 5],
                },
            });
        }
    }, [
        activeLabel,
        activeLat,
        activeLon,
        avatarUrl,
        centerOverride,
        configured,
        displayName,
        homeTempLabel,
        navigate,
        showRangeRings,
        styleRevision,
        theme,
    ]);

    // Mount GPU-smoothed radar frames beneath crisp Retina vector labels
    useEffect(() => {
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;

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
                maxzoom: f.id.startsWith("rv-") ? 7 : 11,
            });
            map.addLayer(
                {
                    id,
                    type: "raster",
                    source: id,
                    paint: {
                        "raster-opacity": i === clamped ? 0.78 : 0,
                        "raster-resampling": "linear",
                        "raster-fade-duration": 0,
                    },
                },
                beforeId,
            );
            ids.push(id);
        }
        radarLayerIdsRef.current = ids;
    }, [frames, styleRevision]);

    // Crossfade active radar frame
    useEffect(() => {
        activeIdxRef.current = safeIdx;
        const map = mapRef.current;
        if (!map || styleRevision === 0 || !map.getStyle()) return;
        const ids = radarLayerIdsRef.current;
        if (ids.length === 0) return;
        const clamped = Math.max(0, Math.min(safeIdx, ids.length - 1));
        for (let i = 0; i < ids.length; i += 1) {
            const id = ids[i];
            if (id && map.getLayer(id)) {
                map.setPaintProperty(id, "raster-opacity", i === clamped ? 0.78 : 0);
            }
        }
    }, [safeIdx, styleRevision]);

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
