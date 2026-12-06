import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    ChevronRight,
    Compass,
    Droplets,
    MapPin,
    Navigation,
    Plus,
    Radio,
    Search,
    Trash2,
    Wind,
    X,
} from "lucide-react";
import { api } from "../api/client";
import {
    describeWmoCode,
    searchWeatherLocations,
    useLocalWeather,
    type GeocodingMatch,
} from "../hooks/useLocalWeather";
import type { SavedRadarLocation, SavedRadarLocationKind } from "../hooks/useRadarLocations";
import { UserAvatar } from "./UserAvatar";

const LOCATION_ICONS = ["📍", "🏔️", "🏢", "🏡", "🏖️", "📡", "⛵", "🌲"] as const;

export type SelectedMapTarget = { type: "home" } | { type: "saved"; locationId: string };

export interface DraftLocationCoords {
    latitude: number;
    longitude: number;
    suggestedLabel?: string;
}

interface RadarLocationDetailCardProps {
    target: SelectedMapTarget;
    homeLocation: { label: string; latitude: number; longitude: number; unit: "F" | "C" };
    savedLocations: SavedRadarLocation[];
    userProfile: { username: string; displayName?: string | null; avatarUrl?: string | null };
    distanceFromHome?: { miles: number; bearing: string } | null;
    zenFullscreen: boolean;
    onFlyTo: (lat: number, lon: number, zoom?: number) => void;
    onUpdateSaved: (id: string, patch: Partial<Omit<SavedRadarLocation, "id">>) => void;
    onRemoveSaved: (id: string) => void;
    onClose: () => void;
}

export function RadarLocationDetailCard({
    target,
    homeLocation,
    savedLocations,
    userProfile,
    distanceFromHome,
    zenFullscreen,
    onFlyTo,
    onUpdateSaved,
    onRemoveSaved,
    onClose,
}: RadarLocationDetailCardProps) {
    const saved =
        target.type === "saved" ? savedLocations.find((l) => l.id === target.locationId) : undefined;
    const isHome = target.type === "home";
    const lat = isHome ? homeLocation.latitude : (saved?.latitude ?? homeLocation.latitude);
    const lon = isHome ? homeLocation.longitude : (saved?.longitude ?? homeLocation.longitude);
    const unit = homeLocation.unit;

    const { data: weather, isLoading: weatherLoading } = useLocalWeather({
        label: isHome ? homeLocation.label : (saved?.name ?? "Location"),
        latitude: lat,
        longitude: lon,
        unit,
    });

    const { data: homeForecast } = useQuery({
        queryKey: [
            "weather-forecast-full",
            homeLocation.latitude.toFixed(3),
            homeLocation.longitude.toFixed(3),
        ],
        queryFn: () => api.getWeatherForecast(homeLocation.latitude, homeLocation.longitude),
        enabled: isHome,
        staleTime: 5 * 60_000,
    });

    const [editingStation, setEditingStation] = useState(false);
    const [stationDraftId, setStationDraftId] = useState(saved?.stationId ?? "");

    if (!isHome && !saved) return null;

    const cond = describeWmoCode(weather?.current.weatherCode ?? 0);
    const CondIcon = cond.Icon;
    const today = weather?.daily[0];
    const pws = isHome ? homeForecast?.local_station : null;
    const windUnit = unit === "C" ? "km/h" : "mph";

    const hudSurface =
        "border border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 text-[var(--text-primary)] shadow-[var(--shadow-lg)] backdrop-blur-xl";

    return (
        <div
            className={`pointer-events-auto absolute inset-x-3 z-[30] max-h-[60dvh] overflow-y-auto rounded-3xl p-4 sm:inset-x-auto sm:top-15 sm:left-3 sm:bottom-auto sm:w-[340px] ${hudSurface} ${
                zenFullscreen
                    ? "bottom-[calc(max(0.85rem,env(safe-area-inset-bottom))+6.75rem)]"
                    : "bottom-[calc(max(0.6rem,env(safe-area-inset-bottom,0px))+10.75rem)]"
            }`}
        >
            {/* Header with Profile Avatar (Home) or Saved Pin Icon */}
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                    {isHome ? (
                        <div className="relative shrink-0">
                            <UserAvatar
                                username={userProfile.username}
                                displayName={userProfile.displayName}
                                avatarUrl={userProfile.avatarUrl}
                                size="md"
                                className="ring-2 ring-[var(--accent)]"
                            />
                            <span
                                title="Home Location"
                                className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--status-ok)]"
                            />
                        </div>
                    ) : (
                        <div
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border text-lg ${
                                saved?.kind === "station"
                                    ? "border-[var(--status-ok)]/50 bg-[var(--status-ok-bg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]"
                            }`}
                        >
                            {saved?.icon || "📍"}
                        </div>
                    )}
                    <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                            <h3 className="truncate text-sm font-bold text-[var(--text-primary)]">
                                {isHome
                                    ? `${userProfile.displayName || userProfile.username}'s Home`
                                    : saved?.name}
                            </h3>
                            <span
                                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                    isHome
                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : saved?.kind === "station"
                                          ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                          : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                }`}
                            >
                                {isHome ? "Home" : saved?.kind === "station" ? "Station" : "Saved"}
                            </span>
                        </div>
                        <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                            {isHome
                                ? homeLocation.label
                                : saved?.label || `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`}
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close location details"
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>

            {/* Live Weather Summary */}
            <div className="mt-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 p-3">
                {weatherLoading && !weather ? (
                    <div className="h-14 animate-pulse rounded-xl bg-[var(--bg-hover)]/60" />
                ) : weather ? (
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-surface)] text-[var(--accent)]">
                                <CondIcon className="h-5 w-5" />
                            </span>
                            <div>
                                <div className="flex items-baseline gap-1.5">
                                    <span className="font-mono text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                                        {weather.current.temperature}°{unit}
                                    </span>
                                    <span className="text-[11px] text-[var(--text-muted)]">
                                        Feels {weather.current.apparentTemperature}°
                                    </span>
                                </div>
                                <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                                    {cond.label}
                                    {today ? ` · H ${today.max}° / L ${today.min}°` : ""}
                                </div>
                            </div>
                        </div>
                    </div>
                ) : (
                    <p className="text-xs text-[var(--text-muted)]">Live forecast unavailable right now.</p>
                )}

                {weather && (
                    <div className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-[var(--border-subtle)]/70 pt-2.5 text-[11px]">
                        <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <Droplets className="h-3.5 w-3.5 text-[var(--status-info)]" />
                            <span className="font-mono font-semibold">{weather.current.humidity}%</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <Wind className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="font-mono font-semibold">
                                {weather.current.windSpeed} {windUnit}
                            </span>
                        </div>
                        <div className="flex items-center gap-1 text-[var(--text-muted)]">
                            <Compass className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate font-mono text-[10.5px]">
                                {distanceFromHome
                                    ? `${distanceFromHome.miles.toFixed(0)} mi ${distanceFromHome.bearing}`
                                    : `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`}
                            </span>
                        </div>
                    </div>
                )}
            </div>

            {/* Home Personal Weather Station Live Telemetry OR Future Multi-Station Link */}
            {isHome ? (
                <div className="mt-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 text-xs">
                    {pws ? (
                        <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--status-ok)]">
                                    <Radio className="h-3.5 w-3.5 animate-pulse" />
                                    {pws.station_name || "Local Weather Station"}
                                </span>
                                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                    LIVE PWS
                                </span>
                            </div>
                            <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                                {typeof pws.temp_f === "number" && (
                                    <div>
                                        <span className="text-[10px] text-[var(--text-muted)]">Temp </span>
                                        {unit === "C"
                                            ? `${(((pws.temp_f - 32) * 5) / 9).toFixed(1)}°C`
                                            : `${pws.temp_f.toFixed(1)}°F`}
                                    </div>
                                )}
                                {typeof pws.pressure_inhg === "number" && (
                                    <div>
                                        <span className="text-[10px] text-[var(--text-muted)]">Baro </span>
                                        {pws.pressure_inhg.toFixed(2)}&quot;
                                    </div>
                                )}
                                {typeof pws.rain_rate_in === "number" && (
                                    <div>
                                        <span className="text-[10px] text-[var(--text-muted)]">Rain </span>
                                        {pws.rain_rate_in.toFixed(2)}&quot;/h
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                                    <Radio className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Personal Weather Station
                                </div>
                                <p className="text-[10.5px] text-[var(--text-muted)]">
                                    Connect an Ecowitt / PoE outdoor sensor on the Weather page.
                                </p>
                            </div>
                            <Link
                                to="/weather"
                                className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:border-[var(--accent)]"
                            >
                                Setup
                            </Link>
                        </div>
                    )}
                </div>
            ) : (
                saved && (
                    <div className="mt-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                                <Radio
                                    className={`h-3.5 w-3.5 ${
                                        saved.kind === "station"
                                            ? "text-[var(--status-ok)]"
                                            : "text-[var(--text-muted)]"
                                    }`}
                                />
                                {saved.kind === "station" ? "Weather Station Pin" : "Location Pin"}
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setStationDraftId(saved.stationId ?? "");
                                    setEditingStation((v) => !v);
                                }}
                                className="cursor-pointer text-[11px] font-semibold text-[var(--accent)] hover:underline"
                            >
                                {editingStation ? "Done" : "Station Settings"}
                            </button>
                        </div>
                        {saved.stationId && !editingStation && (
                            <div className="mt-1 font-mono text-[10.5px] text-[var(--text-muted)]">
                                Station ID: {saved.stationId}
                            </div>
                        )}
                        {editingStation && (
                            <div className="mt-2 space-y-2 border-t border-[var(--border-subtle)]/70 pt-2">
                                <div className="flex gap-1.5">
                                    {(["location", "station"] as const).map((k) => (
                                        <button
                                            key={k}
                                            type="button"
                                            onClick={() => onUpdateSaved(saved.id, { kind: k })}
                                            className={`flex-1 cursor-pointer rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                                                saved.kind === k
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                                            }`}
                                        >
                                            {k === "station" ? "📡 Weather Station" : "📍 Location"}
                                        </button>
                                    ))}
                                </div>
                                {saved.kind === "station" && (
                                    <div className="flex items-center gap-1.5">
                                        <input
                                            type="text"
                                            value={stationDraftId}
                                            onChange={(e) => setStationDraftId(e.target.value)}
                                            placeholder="Optional Station / PASSKEY ID"
                                            className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onUpdateSaved(saved.id, {
                                                    stationId: stationDraftId.trim() || undefined,
                                                });
                                                setEditingStation(false);
                                            }}
                                            className="cursor-pointer rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-fg)]"
                                        >
                                            Save
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )
            )}

            {/* Quick Actions */}
            <div className="mt-3 flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={() => onFlyTo(lat, lon, 9)}
                    className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 px-3 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                >
                    <Navigation className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Center Map
                </button>
                {isHome ? (
                    <Link
                        to="/weather"
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
                    >
                        Full Forecast
                        <ChevronRight className="h-3.5 w-3.5" />
                    </Link>
                ) : (
                    saved && (
                        <button
                            type="button"
                            onClick={() => {
                                onRemoveSaved(saved.id);
                                onClose();
                            }}
                            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] px-3 py-2 text-xs font-semibold text-[var(--status-err)] transition hover:brightness-110"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                        </button>
                    )
                )}
            </div>
        </div>
    );
}

interface RadarLocationsDrawerProps {
    open: boolean;
    homeLocation: { label: string; latitude: number; longitude: number; unit: "F" | "C" };
    homeTemp?: number;
    savedLocations: SavedRadarLocation[];
    userProfile: { username: string; displayName?: string | null; avatarUrl?: string | null };
    draftCoords: DraftLocationCoords | null;
    zenFullscreen: boolean;
    onSelectHome: () => void;
    onSelectSaved: (loc: SavedRadarLocation) => void;
    onAddLocation: (input: Omit<SavedRadarLocation, "id">) => SavedRadarLocation;
    onRemoveLocation: (id: string) => void;
    onClearDraft: () => void;
    onClose: () => void;
}

export function RadarLocationsDrawer({
    open,
    homeLocation,
    homeTemp,
    savedLocations,
    userProfile,
    draftCoords,
    zenFullscreen,
    onSelectHome,
    onSelectSaved,
    onAddLocation,
    onRemoveLocation,
    onClearDraft,
    onClose,
}: RadarLocationsDrawerProps) {
    const [adding, setAdding] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [matches, setMatches] = useState<GeocodingMatch[]>([]);
    const [searching, setSearching] = useState(false);
    const [picked, setPicked] = useState<{ label: string; latitude: number; longitude: number } | null>(null);
    const [customName, setCustomName] = useState("");
    const [kind, setKind] = useState<SavedRadarLocationKind>("location");
    const [stationId, setStationId] = useState("");
    const [icon, setIcon] = useState<string>("📍");

    const isAdding = adding || draftCoords !== null;
    const effectivePicked =
        picked ??
        (draftCoords
            ? {
                  label:
                      draftCoords.suggestedLabel ||
                      `${draftCoords.latitude.toFixed(3)}°, ${draftCoords.longitude.toFixed(3)}°`,
                  latitude: draftCoords.latitude,
                  longitude: draftCoords.longitude,
              }
            : null);

    useEffect(() => {
        const q = searchQuery.trim();
        if (q.length < 2) return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            setSearching(true);
            void searchWeatherLocations(q)
                .then((res) => {
                    if (!cancelled) setMatches(res);
                })
                .finally(() => {
                    if (!cancelled) setSearching(false);
                });
        }, 260);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [searchQuery]);

    const visibleMatches = searchQuery.trim().length >= 2 ? matches : [];

    if (!open) return null;

    const resetAddForm = () => {
        setAdding(false);
        setSearchQuery("");
        setMatches([]);
        setPicked(null);
        setCustomName("");
        setKind("location");
        setStationId("");
        setIcon("📍");
        onClearDraft();
    };

    const handleSave = () => {
        if (!effectivePicked) return;
        const finalName = customName.trim() || effectivePicked.label.split(",")[0]?.trim() || "Saved Pin";
        const created = onAddLocation({
            name: finalName,
            label: effectivePicked.label,
            latitude: effectivePicked.latitude,
            longitude: effectivePicked.longitude,
            kind,
            stationId: kind === "station" && stationId.trim() ? stationId.trim() : undefined,
            icon: kind === "station" && icon === "📍" ? "📡" : icon,
        });
        resetAddForm();
        onSelectSaved(created);
    };

    const hudSurface =
        "border border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 text-[var(--text-primary)] shadow-[var(--shadow-lg)] backdrop-blur-xl";

    return (
        <div
            className={`pointer-events-auto absolute inset-x-3 z-[32] max-h-[65dvh] overflow-y-auto rounded-3xl p-4 sm:inset-x-auto sm:top-15 sm:left-3 sm:bottom-auto sm:w-[340px] ${hudSurface} ${
                zenFullscreen
                    ? "bottom-[calc(max(0.85rem,env(safe-area-inset-bottom))+6.75rem)]"
                    : "bottom-[calc(max(0.6rem,env(safe-area-inset-bottom,0px))+10.75rem)]"
            }`}
        >
            <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                    <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Locations &amp; Stations
                </div>
                <div className="flex items-center gap-1">
                    {!isAdding && (
                        <button
                            type="button"
                            onClick={() => setAdding(true)}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 text-[11px] font-semibold text-[var(--accent-fg)]"
                        >
                            <Plus className="h-3.5 w-3.5" />
                            Add
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => {
                            resetAddForm();
                            onClose();
                        }}
                        aria-label="Close locations"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {isAdding ? (
                <div className="space-y-3 text-xs">
                    {!effectivePicked ? (
                        <div className="space-y-2">
                            <div className="relative">
                                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder="Search city, town, or area..."
                                    autoFocus
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 py-2 pr-3 pl-8.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                                />
                            </div>
                            {searching && (
                                <p className="px-1 text-[11px] text-[var(--text-muted)]">Searching…</p>
                            )}
                            {visibleMatches.length > 0 && (
                                <div className="space-y-1">
                                    {visibleMatches.map((m) => {
                                        const label = [m.name, m.admin1, m.country_code]
                                            .filter(Boolean)
                                            .join(", ");
                                        return (
                                            <button
                                                key={m.id}
                                                type="button"
                                                onClick={() => {
                                                    setPicked({
                                                        label,
                                                        latitude: m.latitude,
                                                        longitude: m.longitude,
                                                    });
                                                    setCustomName(m.name);
                                                }}
                                                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-2 text-left transition hover:border-[var(--accent)]"
                                            >
                                                <span className="truncate font-semibold text-[var(--text-primary)]">
                                                    {label}
                                                </span>
                                                <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                                                    {m.latitude.toFixed(2)}°, {m.longitude.toFixed(2)}°
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                            <p className="px-1 text-[10.5px] text-[var(--text-muted)]">
                                Tip: You can also tap anywhere on the map and choose &ldquo;Save
                                Location&rdquo;.
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-2.5">
                            <div className="flex items-center justify-between rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/50 px-3 py-2">
                                <div className="min-w-0">
                                    <div className="truncate font-semibold text-[var(--text-primary)]">
                                        {effectivePicked.label}
                                    </div>
                                    <div className="font-mono text-[10px] text-[var(--text-muted)]">
                                        {effectivePicked.latitude.toFixed(4)}°,{" "}
                                        {effectivePicked.longitude.toFixed(4)}°
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setPicked(null);
                                        onClearDraft();
                                        setAdding(true);
                                    }}
                                    className="cursor-pointer text-[11px] font-semibold text-[var(--accent)] hover:underline"
                                >
                                    Change
                                </button>
                            </div>

                            <div>
                                <label className="mb-1 block text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Pin Name
                                </label>
                                <input
                                    type="text"
                                    value={customName}
                                    onChange={(e) => setCustomName(e.target.value)}
                                    placeholder="e.g. Cabin, Work, Lake House"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                                />
                            </div>

                            <div>
                                <label className="mb-1 block text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Pin Type
                                </label>
                                <div className="grid grid-cols-2 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => setKind("location")}
                                        className={`cursor-pointer rounded-xl border px-2.5 py-2 text-left text-[11px] font-semibold transition ${
                                            kind === "location"
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        📍 Location Pin
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setKind("station");
                                            if (icon === "📍") setIcon("📡");
                                        }}
                                        className={`cursor-pointer rounded-xl border px-2.5 py-2 text-left text-[11px] font-semibold transition ${
                                            kind === "station"
                                                ? "border-[var(--status-ok)] bg-[var(--status-ok-bg)] text-[var(--text-primary)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        📡 Weather Station
                                    </button>
                                </div>
                            </div>

                            {kind === "station" && (
                                <div>
                                    <label className="mb-1 block text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                        Station ID (Optional)
                                    </label>
                                    <input
                                        type="text"
                                        value={stationId}
                                        onChange={(e) => setStationId(e.target.value)}
                                        placeholder="Ecowitt / PWS ID for future telemetry"
                                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-3 py-2 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                                    />
                                </div>
                            )}

                            <div>
                                <label className="mb-1 block text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Icon
                                </label>
                                <div className="flex flex-wrap gap-1.5">
                                    {LOCATION_ICONS.map((em) => (
                                        <button
                                            key={em}
                                            type="button"
                                            onClick={() => setIcon(em)}
                                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border text-sm transition ${
                                                icon === em
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--bg-hover)]"
                                            }`}
                                        >
                                            {em}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                            type="button"
                            onClick={resetAddForm}
                            className="cursor-pointer rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={!effectivePicked}
                            onClick={handleSave}
                            className="cursor-pointer rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                            Save Pin
                        </button>
                    </div>
                </div>
            ) : (
                <div className="space-y-1.5 text-xs">
                    {/* Home Row */}
                    <button
                        type="button"
                        onClick={() => {
                            onSelectHome();
                            onClose();
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/35 p-2.5 text-left transition hover:border-[var(--accent)]"
                    >
                        <div className="flex min-w-0 items-center gap-2.5">
                            <UserAvatar
                                username={userProfile.username}
                                displayName={userProfile.displayName}
                                avatarUrl={userProfile.avatarUrl}
                                size="sm"
                                className="ring-2 ring-[var(--accent)]"
                            />
                            <div className="min-w-0">
                                <div className="truncate font-bold text-[var(--text-primary)]">
                                    {userProfile.displayName || userProfile.username}&apos;s Home
                                </div>
                                <div className="truncate text-[11px] text-[var(--text-muted)]">
                                    {homeLocation.label}
                                </div>
                            </div>
                        </div>
                        {typeof homeTemp === "number" && (
                            <span className="shrink-0 font-mono text-sm font-bold text-[var(--text-primary)]">
                                {Math.round(homeTemp)}°{homeLocation.unit}
                            </span>
                        )}
                    </button>

                    {/* Saved Locations / Stations */}
                    {savedLocations.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-4 text-center">
                            <p className="text-xs font-semibold text-[var(--text-secondary)]">
                                No extra locations yet
                            </p>
                            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                Pin cabins, work, family cities, or future weather stations to track them on
                                the radar.
                            </p>
                        </div>
                    ) : (
                        savedLocations.map((loc) => (
                            <div
                                key={loc.id}
                                className="flex items-center gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 p-2 transition hover:border-[var(--border-strong)]"
                            >
                                <button
                                    type="button"
                                    onClick={() => {
                                        onSelectSaved(loc);
                                        onClose();
                                    }}
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                >
                                    <span
                                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-sm ${
                                            loc.kind === "station"
                                                ? "bg-[var(--status-ok-bg)]"
                                                : "bg-[var(--bg-surface)]"
                                        }`}
                                    >
                                        {loc.icon}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5">
                                            <span className="truncate font-semibold text-[var(--text-primary)]">
                                                {loc.name}
                                            </span>
                                            {loc.kind === "station" && (
                                                <span className="rounded-full bg-[var(--status-ok-bg)] px-1.5 py-0.2 text-[9px] font-bold uppercase text-[var(--status-ok)]">
                                                    Station
                                                </span>
                                            )}
                                        </div>
                                        <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                            {loc.label ||
                                                `${loc.latitude.toFixed(3)}°, ${loc.longitude.toFixed(3)}°`}
                                        </div>
                                    </div>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onRemoveLocation(loc.id)}
                                    aria-label={`Remove ${loc.name}`}
                                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        ))
                    )}
                </div>
            )}
        </div>
    );
}
