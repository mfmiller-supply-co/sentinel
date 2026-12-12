import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    Expand,
    Home,
    LocateFixed,
    MapPin,
    Moon,
    Plus,
    Radio,
    RefreshCw,
    Search,
    Snowflake,
    Trash2,
    X,
    Zap,
} from "lucide-react";
import { Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type WeatherAlertItem } from "../api/client";
import { LiveWeatherRadar } from "../components/LiveWeatherRadar";
import { RollingNumber } from "../components/RollingNumber";
import { Button, SegmentedControl } from "../components/ui";
import {
    buildPlainEnglishSummary,
    buildTempBarGradient,
    describeAqi,
    formatDayShort,
    formatDurationHM,
    formatHourShort,
    formatIsoClock,
    toCardinal,
    toUnitPrecip,
    toUnitTemp,
    toUnitTempPrecise,
    toUnitWind,
} from "../components/weather/WeatherHelpers";
import {
    ActivityReadinessStrip,
    AirQualityCard,
    BarometerGaugeCard,
    HumidityComfortCard,
    NextHourPrecipCard,
    SolarMoonCard,
    UvVisibilityCard,
    WeatherHeroAtmosphere,
    WindCompassCard,
} from "../components/weather/WeatherInstruments";
import {
    describeWmoCode,
    searchWeatherLocations,
    useLocalWeather,
    type GeocodingMatch,
} from "../hooks/useLocalWeather";
import { useRadarLocations } from "../hooks/useRadarLocations";
import { toast } from "../store/toastStore";
import { useUiStore, type WeatherLocationPref } from "../store/uiStore";

type HourlyChartMetric = "temp" | "precip" | "wind" | "uv" | "humidity";

function AlertBanner({ alerts }: { alerts: WeatherAlertItem[] }) {
    const [expanded, setExpanded] = useState(false);
    const first = alerts[0];
    if (!first) return null;

    const isSevere =
        first.severity.toLowerCase() === "extreme" ||
        first.severity.toLowerCase() === "severe" ||
        first.event.toLowerCase().includes("warning");

    return (
        <div
            className={`rounded-2xl border bg-[var(--bg-surface-solid)]/95 shadow-lg ${
                isSevere
                    ? "border-[var(--status-err)]/55 text-[var(--text-primary)]"
                    : "border-[var(--status-warn)]/50 text-[var(--text-primary)]"
            }`}
        >
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
            >
                <div className="flex min-w-0 items-center gap-2.5">
                    <AlertTriangle
                        className={`h-4 w-4 shrink-0 ${isSevere ? "text-[var(--status-err)]" : "text-[var(--status-warn)]"}`}
                    />
                    <div className="min-w-0">
                        <div
                            className={`flex flex-wrap items-center gap-1.5 text-xs font-bold uppercase tracking-wider ${
                                isSevere ? "text-[var(--status-err)]" : "text-[var(--status-warn)]"
                            }`}
                        >
                            <span>{first.event}</span>
                            {alerts.length > 1 && (
                                <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 text-[10px]">
                                    +{alerts.length - 1} more
                                </span>
                            )}
                        </div>
                        <p className="truncate text-[12.5px] opacity-95">{first.headline}</p>
                    </div>
                </div>
                {expanded ? (
                    <ChevronUp className="h-4 w-4 shrink-0 opacity-80" />
                ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-80" />
                )}
            </button>

            {expanded && (
                <div className="space-y-3 border-t border-[var(--border-subtle)] px-4 py-3 text-xs">
                    {alerts.map((a) => (
                        <div key={a.id} className="space-y-1">
                            <div className="font-bold">{a.event}</div>
                            {a.area_desc && <p className="text-[11px] opacity-80">Areas: {a.area_desc}</p>}
                            {a.description && (
                                <p className="whitespace-pre-line leading-relaxed opacity-90">
                                    {a.description}
                                </p>
                            )}
                            {a.instruction && (
                                <p className="rounded-xl bg-[var(--bg-subtle)] p-2.5 font-medium text-[var(--text-primary)]">
                                    {a.instruction}
                                </p>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

export function WeatherPage() {
    const qc = useQueryClient();
    const { location: homeLocation, configured } = useLocalWeather();
    const {
        locations: savedLocations,
        addLocation: addSavedLocation,
        removeLocation: removeSavedLocation,
    } = useRadarLocations();

    const setWeatherLocationStore = useUiStore((s) => s.setWeatherLocation);
    const setWeatherLocation = (next: WeatherLocationPref) => {
        setWeatherLocationStore(next);
        qc.setQueryData(["preference", "home_location"], next);
        void api.putPreference("home_location", next).catch(() => {});
    };

    // Active location: "home" or a saved location ID
    const [selectedLocId, setSelectedLocId] = useState<string>("home");
    const [locPickerMode, setLocPickerMode] = useState<"closed" | "edit-home" | "add-saved">(
        !configured ? "edit-home" : "closed",
    );
    const [locQuery, setLocQuery] = useState("");
    const [locMatches, setLocMatches] = useState<GeocodingMatch[]>([]);
    const [locSearching, setLocSearching] = useState(false);
    const [locError, setLocError] = useState<string | null>(null);

    const [hourlyMetric, setHourlyMetric] = useState<HourlyChartMetric>("temp");
    const [selectedHourIdx, setSelectedHourIdx] = useState<number>(0);
    const [expandedDay, setExpandedDay] = useState<string | null>(null);
    const [radarFullscreen, setRadarFullscreen] = useState(false);
    const [pwsGuideOpen, setPwsGuideOpen] = useState(false);
    const [copiedUrl, setCopiedUrl] = useState(false);

    const activeSavedLoc = useMemo(
        () =>
            selectedLocId === "home" ? null : (savedLocations.find((l) => l.id === selectedLocId) ?? null),
        [savedLocations, selectedLocId],
    );

    const isViewingHome = !activeSavedLoc;
    const activeLat = activeSavedLoc ? activeSavedLoc.latitude : homeLocation.latitude;
    const activeLon = activeSavedLoc ? activeSavedLoc.longitude : homeLocation.longitude;
    const activeLabel = activeSavedLoc ? activeSavedLoc.name : homeLocation.label;
    const activeConfigured = configured || Boolean(activeSavedLoc);

    const {
        data: forecast,
        isLoading,
        isFetching,
        refetch,
    } = useQuery({
        queryKey: [
            "weather-full-forecast",
            activeLat.toFixed(3),
            activeLon.toFixed(3),
            isViewingHome ? "home" : "remote",
        ],
        queryFn: () => api.getWeatherForecast(activeLat, activeLon, isViewingHome),
        enabled: activeConfigured,
        staleTime: 3 * 60_000,
        gcTime: 30 * 60_000,
        refetchInterval: 5 * 60_000,
        placeholderData: (prev) => prev,
    });

    const simulateStationMut = useMutation({
        mutationFn: () => {
            const baseTemp = forecast?.regional_current.temp_f ?? 52.0;
            const baseHum = forecast?.regional_current.humidity_pct ?? 58.0;
            const basePres = forecast?.regional_current.pressure_inhg ?? 30.08;
            return api.ingestWeatherStation({
                station_name: "Backyard Weather Station",
                station_type: "Personal Weather Station (Demo)",
                temp_f: Number((baseTemp - 0.8).toFixed(1)),
                humidity_pct: Math.min(99, Math.round(baseHum + 2)),
                pressure_inhg: Number(basePres.toFixed(2)),
                wind_speed_mph: Number(((forecast?.regional_current.wind_speed_mph ?? 6) * 0.9).toFixed(1)),
                wind_gust_mph: Number(((forecast?.regional_current.wind_gust_mph ?? 11) * 0.95).toFixed(1)),
                wind_dir_deg: forecast?.regional_current.wind_dir_deg ?? 240,
                rain_rate_in: 0,
                rain_daily_in: 0.04,
                uv_index: forecast?.regional_current.uv_index ?? 1.5,
                solar_radiation_wm2: forecast?.regional_current.is_day ? 285 : 0,
            });
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["weather-full-forecast"] });
            toast.ok("Backyard station reading aggregated into live weather");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not ingest station reading");
        },
    });

    const clearStationMut = useMutation({
        mutationFn: api.clearWeatherStation,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["weather-full-forecast"] });
            toast.ok("Cleared local weather station reading");
        },
    });

    const handleSearchCity = async () => {
        if (locQuery.trim().length < 2) return;
        setLocSearching(true);
        setLocError(null);
        try {
            const res = await searchWeatherLocations(locQuery);
            setLocMatches(res);
            if (res.length === 0) setLocError("No matching cities found.");
        } catch {
            setLocError("Location search failed.");
        } finally {
            setLocSearching(false);
        }
    };

    const handleUseBrowserGeo = () => {
        if (typeof navigator === "undefined" || !navigator.geolocation) {
            setLocError("Browser geolocation unavailable.");
            return;
        }
        setLocError(null);
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setWeatherLocation({
                    label: "Current Location",
                    latitude: Number(pos.coords.latitude.toFixed(4)),
                    longitude: Number(pos.coords.longitude.toFixed(4)),
                    unit: homeLocation.unit,
                });
                setSelectedLocId("home");
                setLocPickerMode("closed");
            },
            () => setLocError("Location permission denied — search by city name instead."),
            { timeout: 8_000 },
        );
    };

    const ingestUrl =
        typeof window !== "undefined"
            ? `${window.location.origin}/api/v1/weather/station/ingest`
            : "/api/v1/weather/station/ingest";

    const handleCopyIngestUrl = async () => {
        try {
            await navigator.clipboard.writeText(ingestUrl);
            setCopiedUrl(true);
            toast.ok("Copied local station ingest URL");
            window.setTimeout(() => setCopiedUrl(false), 2000);
        } catch {
            toast.err("Could not copy to clipboard");
        }
    };

    const unit = homeLocation.unit;
    const speedUnit = unit === "C" ? "km/h" : "mph";
    const cur = forecast?.current;
    const reg = forecast?.regional_current;
    const today = forecast?.daily[0];
    const cond = describeWmoCode(cur?.weather_code ?? 0);

    const hourly48 = useMemo(() => (forecast?.hourly ?? []).slice(0, 48), [forecast?.hourly]);
    const safeHourIdx = Math.min(selectedHourIdx, Math.max(0, hourly48.length - 1));
    const inspectedHour = hourly48[safeHourIdx] ?? null;

    const hourlyChartData = useMemo(
        () =>
            hourly48.slice(0, 24).map((h, idx) => ({
                label: formatHourShort(h.time, idx),
                temp: toUnitTemp(h.temp_f, unit),
                feelsLike: toUnitTemp(h.feels_like_f ?? h.temp_f, unit),
                precipProb: Math.round(h.precip_prob_pct ?? 0),
                precipIn: Number((h.precip_in ?? 0).toFixed(2)),
                wind: toUnitWind(h.wind_speed_mph ?? 0, unit),
                gust: toUnitWind(h.wind_gust_mph ?? h.wind_speed_mph ?? 0, unit),
                uv: Number((h.uv_index ?? 0).toFixed(1)),
                humidity: Math.round(h.humidity_pct ?? 0),
                dewPoint: typeof h.dew_point_f === "number" ? toUnitTemp(h.dew_point_f, unit) : null,
            })),
        [hourly48, unit],
    );

    const peakUvToday = useMemo(() => {
        let best = 0;
        let clock: string | null = null;
        for (const h of hourly48.slice(0, 18)) {
            const u = h.uv_index ?? 0;
            if (u > best) {
                best = u;
                clock = formatIsoClock(h.time);
            }
        }
        return { value: best > 0 ? best : (today?.uv_index_max ?? null), clock };
    }, [hourly48, today?.uv_index_max]);

    const tenDay = useMemo(() => (forecast?.daily ?? []).slice(0, 10), [forecast?.daily]);
    const tenDayRange = useMemo(() => {
        if (tenDay.length === 0) return { min: 0, max: 100 };
        let min = Number.POSITIVE_INFINITY;
        let max = Number.NEGATIVE_INFINITY;
        for (const d of tenDay) {
            const lo = toUnitTemp(d.temp_min_f, unit);
            const hi = toUnitTemp(d.temp_max_f, unit);
            if (lo < min) min = lo;
            if (hi > max) max = hi;
        }
        return { min, max: Math.max(min + 1, max) };
    }, [tenDay, unit]);

    const plainEnglishSummary = useMemo(
        () => (forecast ? buildPlainEnglishSummary(forecast, unit) : ""),
        [forecast, unit],
    );

    const aqiInfo = describeAqi(forecast?.air_quality?.us_aqi);
    const localStation = isViewingHome ? forecast?.local_station : null;
    const usingLocalStation = Boolean(localStation?.is_fresh);
    const effectivePressureTrend = localStation?.pressure_trend ?? forecast?.regional_pressure_trend ?? null;

    const radarCenterOverride = useMemo(() => {
        if (!activeSavedLoc) return null;
        return {
            latitude: activeSavedLoc.latitude,
            longitude: activeSavedLoc.longitude,
            label: activeSavedLoc.name,
            tempLabel: cur ? `${toUnitTemp(cur.temp_f, unit)}°` : undefined,
        };
    }, [activeSavedLoc, cur, unit]);

    return (
        <div className="w-full space-y-4 pb-6">
            {/* Household-Synced Multi-Location Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                    className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5"
                    data-ptr-ignore="true"
                >
                    <button
                        type="button"
                        onClick={() => {
                            setSelectedLocId("home");
                            setSelectedHourIdx(0);
                            setExpandedDay(null);
                        }}
                        className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition ${
                            isViewingHome
                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Home className="h-3.5 w-3.5" />
                        <span className="max-w-[160px] truncate">{homeLocation.label}</span>
                    </button>

                    {savedLocations.map((loc) => {
                        const active = selectedLocId === loc.id;
                        return (
                            <div
                                key={loc.id}
                                className={`inline-flex h-8 shrink-0 items-center rounded-full border transition ${
                                    active
                                        ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSelectedLocId(loc.id);
                                        setSelectedHourIdx(0);
                                        setExpandedDay(null);
                                    }}
                                    className="inline-flex h-full cursor-pointer items-center gap-1.5 pl-3 pr-2 text-xs font-semibold"
                                >
                                    <span>{loc.icon}</span>
                                    <span className="max-w-[130px] truncate">{loc.name}</span>
                                </button>
                                <button
                                    type="button"
                                    aria-label={`Remove ${loc.name}`}
                                    onClick={() => {
                                        if (active) setSelectedLocId("home");
                                        removeSavedLocation(loc.id);
                                    }}
                                    className="mr-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full opacity-60 transition hover:bg-black/15 hover:opacity-100"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </div>
                        );
                    })}

                    <button
                        type="button"
                        onClick={() => setLocPickerMode((m) => (m === "add-saved" ? "closed" : "add-saved"))}
                        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]/55 px-2.5 text-xs font-semibold text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add City</span>
                    </button>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                    <SegmentedControl
                        ariaLabel="Temperature unit"
                        value={unit}
                        onChange={(u) => setWeatherLocation({ ...homeLocation, unit: u })}
                        tone="accent"
                        size="xs"
                        pill
                        className="w-[74px] shrink-0"
                        options={[
                            { value: "F", label: "°F" },
                            { value: "C", label: "°C" },
                        ]}
                    />
                    <button
                        type="button"
                        onClick={() => void refetch()}
                        aria-label="Refresh weather"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
                    </button>
                </div>
            </div>

            {/* Atmospheric Dynamic Weather Hero */}
            <section className="sentinel-surface-card relative overflow-hidden rounded-3xl p-5 sm:p-6">
                <WeatherHeroAtmosphere
                    weatherCode={cur?.weather_code ?? 0}
                    isDay={cur?.is_day ?? true}
                    windSpeedMph={cur?.wind_speed_mph ?? 6}
                />

                {/* Top Location & Station Status Row */}
                <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() =>
                                setLocPickerMode((m) => (m === "edit-home" ? "closed" : "edit-home"))
                            }
                            className="inline-flex min-h-[32px] max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)]/92 px-3 py-1 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--border-strong)]"
                        >
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            <span className="truncate">{activeLabel}</span>
                            {isViewingHome && (
                                <span className="shrink-0 whitespace-nowrap text-[var(--text-muted)]">
                                    · Edit<span className="hidden sm:inline"> Home</span>
                                </span>
                            )}
                        </button>

                        {usingLocalStation && (
                            <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--status-ok)]">
                                <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--status-ok)]" />
                                <span className="truncate">{localStation?.station_name}</span>
                            </span>
                        )}
                    </div>

                    {forecast && (
                        <span className="hidden font-mono text-[11px] text-[var(--text-muted)] sm:inline">
                            {forecast.timezone} · Updated {formatIsoClock(forecast.fetched_at)}
                        </span>
                    )}
                </div>

                {/* Inline City Picker (Edit Home or Add Saved City) */}
                {locPickerMode !== "closed" && (
                    <div className="relative z-10 mt-4 max-w-md space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)]/95 p-3 shadow-md">
                        <div className="flex items-center justify-between text-xs font-bold text-[var(--text-primary)]">
                            <span>
                                {locPickerMode === "add-saved"
                                    ? "Pin a City (syncs with Radar)"
                                    : "Set Home Weather Location"}
                            </span>
                            <button
                                type="button"
                                onClick={() => setLocPickerMode("closed")}
                                aria-label="Close location search"
                                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                        <div className="flex items-center gap-2">
                            <input
                                value={locQuery}
                                onChange={(e) => setLocQuery(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        void handleSearchCity();
                                    }
                                }}
                                placeholder="Search city or town (e.g. Boston, Austin, Tokyo)…"
                                className="h-9 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                            />
                            <button
                                type="button"
                                disabled={locSearching}
                                onClick={() => void handleSearchCity()}
                                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--accent-fg)]"
                            >
                                <Search className="h-4 w-4" />
                            </button>
                        </div>
                        {locPickerMode === "edit-home" && (
                            <button
                                type="button"
                                onClick={handleUseBrowserGeo}
                                className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[var(--accent)] hover:underline"
                            >
                                <LocateFixed className="h-3.5 w-3.5" />
                                Use my current GPS location
                            </button>
                        )}
                        {locError && <p className="text-[11.5px] text-[var(--status-warn)]">{locError}</p>}
                        {locMatches.length > 0 && (
                            <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                                {locMatches.map((m) => {
                                    const fullLabel = m.admin1 ? `${m.name}, ${m.admin1}` : m.name;
                                    return (
                                        <button
                                            key={m.id}
                                            type="button"
                                            onClick={() => {
                                                if (locPickerMode === "add-saved") {
                                                    const created = addSavedLocation({
                                                        name: m.name,
                                                        label: fullLabel,
                                                        latitude: Number(m.latitude.toFixed(4)),
                                                        longitude: Number(m.longitude.toFixed(4)),
                                                        kind: "location",
                                                        icon: "📍",
                                                    });
                                                    setSelectedLocId(created.id);
                                                    toast.ok(`Pinned ${fullLabel} to Weather & Radar`);
                                                } else {
                                                    setWeatherLocation({
                                                        label: fullLabel,
                                                        latitude: Number(m.latitude.toFixed(4)),
                                                        longitude: Number(m.longitude.toFixed(4)),
                                                        unit,
                                                    });
                                                    setSelectedLocId("home");
                                                }
                                                setLocMatches([]);
                                                setLocQuery("");
                                                setLocPickerMode("closed");
                                            }}
                                            className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                        >
                                            <span className="truncate font-medium">{fullLabel}</span>
                                            <span className="ml-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                {m.country_code}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                {/* Main Conditions Readout */}
                {!activeConfigured ? (
                    <div className="relative z-10 mt-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-5 text-sm text-[var(--text-secondary)]">
                        Search for your city above or use GPS to unlock live Doppler radar, 15-minute
                        precipitation nowcasts, 48-hour charts, 10-day forecast, air quality, and local
                        weather station aggregation.
                    </div>
                ) : isLoading || !cur ? (
                    <div className="relative z-10 mt-6 space-y-3">
                        <div className="sentinel-shimmer h-16 w-44 rounded-2xl" />
                        <div className="sentinel-shimmer h-6 w-72 rounded-xl" />
                    </div>
                ) : (
                    <div className="relative z-10 mt-5 space-y-4">
                        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
                            <div className="min-w-0">
                                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                                    <span className="font-mono text-6xl font-bold leading-none tracking-tight tabular-nums text-[var(--text-primary)] sm:text-7xl">
                                        <RollingNumber
                                            value={
                                                usingLocalStation
                                                    ? toUnitTempPrecise(cur.temp_f, unit)
                                                    : toUnitTemp(cur.temp_f, unit)
                                            }
                                            decimals={usingLocalStation ? 1 : 0}
                                            suffix="°"
                                        />
                                    </span>
                                    <span className="text-lg font-semibold text-[var(--text-secondary)] sm:text-xl">
                                        {cond.label}
                                    </span>
                                </div>
                                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)] sm:text-[13px]">
                                    <span>Feels like {toUnitTemp(cur.feels_like_f, unit)}°</span>
                                    {today && (
                                        <span className="font-mono font-semibold text-[var(--text-secondary)]">
                                            H {toUnitTemp(today.temp_max_f, unit)}° · L{" "}
                                            {toUnitTemp(today.temp_min_f, unit)}°
                                        </span>
                                    )}
                                    {usingLocalStation && reg && (
                                        <span className="rounded-md bg-[var(--status-ok-bg)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--status-ok)]">
                                            Regional {toUnitTemp(reg.temp_f, unit)}°
                                            {typeof localStation?.regional_temp_delta_f === "number"
                                                ? ` (${localStation.regional_temp_delta_f >= 0 ? "+" : ""}${
                                                      unit === "C"
                                                          ? (
                                                                (localStation.regional_temp_delta_f * 5) /
                                                                9
                                                            ).toFixed(1)
                                                          : localStation.regional_temp_delta_f.toFixed(1)
                                                  }°)`
                                                : ""}
                                        </span>
                                    )}
                                </div>
                            </div>

                            {/* Compact Glance Metrics */}
                            <div className="grid grid-cols-2 gap-2 sm:w-auto sm:grid-cols-4">
                                <div className="rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/92 px-3 py-2">
                                    <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Humidity
                                    </div>
                                    <div className="mt-0.5 whitespace-nowrap font-mono text-sm font-bold tabular-nums text-[var(--text-primary)] sm:text-base">
                                        {Math.round(cur.humidity_pct)}%
                                    </div>
                                </div>
                                <div className="rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/92 px-3 py-2">
                                    <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Wind
                                    </div>
                                    <div className="mt-0.5 whitespace-nowrap font-mono text-sm font-bold tabular-nums text-[var(--text-primary)] sm:text-base">
                                        {toUnitWind(cur.wind_speed_mph, unit)}{" "}
                                        <span className="text-[10px] font-normal text-[var(--text-muted)]">
                                            {toCardinal(cur.wind_dir_deg)}
                                        </span>
                                    </div>
                                </div>
                                <div className="rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/92 px-3 py-2">
                                    <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        UV
                                    </div>
                                    <div className="mt-0.5 whitespace-nowrap font-mono text-sm font-bold tabular-nums text-[var(--text-primary)] sm:text-base">
                                        {typeof cur.uv_index === "number" ? cur.uv_index.toFixed(0) : "—"}
                                    </div>
                                </div>
                                <div className="rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/92 px-3 py-2">
                                    <div className="truncate text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        AQI
                                    </div>
                                    <div
                                        className="mt-0.5 whitespace-nowrap font-mono text-sm font-bold tabular-nums sm:text-base"
                                        style={{ color: aqiInfo.color }}
                                    >
                                        {forecast?.air_quality?.us_aqi ?? "—"}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Plain-English Forecast Briefing */}
                        {plainEnglishSummary && (
                            <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)]/92 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                                {plainEnglishSummary}
                            </div>
                        )}
                    </div>
                )}

                {/* Active NWS Watches & Warnings */}
                {forecast && forecast.alerts.length > 0 && (
                    <div className="relative z-10 mt-4">
                        <AlertBanner alerts={forecast.alerts} />
                    </div>
                )}
            </section>

            {/* Next-2-Hour Hyperlocal Precipitation Nowcast */}
            {forecast && <NextHourPrecipCard forecast={forecast} unit={unit} />}

            {/* 48-Hour Interactive Forecast Carousel + Multi-Metric Chart */}
            {hourly48.length > 0 && (
                <section className="sentinel-surface-card space-y-3 rounded-3xl p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                            Hourly Forecast
                        </h2>
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">Next 48h</span>
                    </div>

                    {/* Scrollable 48h Strip with Day Dividers */}
                    <div
                        className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto overflow-y-hidden px-1 pt-3 pb-1"
                        style={{ touchAction: "pan-x pan-y" }}
                        data-ptr-ignore="true"
                    >
                        {hourly48.map((h, idx) => {
                            const hc = describeWmoCode(h.weather_code);
                            const HIcon = !h.is_day && h.weather_code <= 1 ? Moon : hc.Icon;
                            const prob = Math.round(h.precip_prob_pct ?? 0);
                            const isSelected = idx === safeHourIdx;
                            const prevDay = idx > 0 ? hourly48[idx - 1]?.time.slice(0, 10) : null;
                            const curDay = h.time.slice(0, 10);
                            const isNewDay = Boolean(prevDay && curDay !== prevDay);
                            const dayBadge = isNewDay
                                ? new Date(`${curDay}T12:00:00`).toLocaleDateString([], { weekday: "short" })
                                : null;

                            return (
                                <button
                                    key={h.time}
                                    type="button"
                                    onClick={() => setSelectedHourIdx(idx)}
                                    className={`relative flex w-[72px] shrink-0 cursor-pointer flex-col items-center justify-between gap-1.5 rounded-2xl border px-2 py-2.5 text-center transition ${
                                        isSelected
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)]/70 shadow-sm"
                                            : idx === 0
                                              ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/30 hover:border-[var(--accent)]/60"
                                              : "border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 hover:border-[var(--border-strong)]"
                                    }`}
                                >
                                    {dayBadge && (
                                        <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[var(--accent)] px-1.5 py-[1px] text-[9px] font-bold uppercase tracking-wide text-[var(--accent-fg)] shadow-sm">
                                            {dayBadge}
                                        </span>
                                    )}
                                    <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                                        {formatHourShort(h.time, idx)}
                                    </span>
                                    <HIcon className="h-4.5 w-4.5 text-[var(--accent)]" />
                                    <span className="min-h-[14px] font-mono text-[10px] font-bold text-[var(--status-info)]">
                                        {prob >= 10 ? `${prob}%` : ""}
                                    </span>
                                    <span className="font-mono text-sm font-bold tabular-nums text-[var(--text-primary)]">
                                        {toUnitTemp(h.temp_f, unit)}°
                                    </span>
                                    {typeof h.wind_speed_mph === "number" && (
                                        <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
                                            {toUnitWind(h.wind_speed_mph, unit)}
                                            {unit === "C" ? "k" : "m"}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    {/* Selected Hour Inspector Strip */}
                    {inspectedHour && (
                        <div className="grid grid-cols-3 gap-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 px-3 py-2.5 text-xs sm:grid-cols-6">
                            <div>
                                <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                    {safeHourIdx === 0 ? "Now" : formatIsoClock(inspectedHour.time)}
                                </div>
                                <div className="mt-0.5 truncate font-semibold text-[var(--text-primary)]">
                                    {describeWmoCode(inspectedHour.weather_code).label}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                    Feels Like
                                </div>
                                <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                    {toUnitTemp(inspectedHour.feels_like_f ?? inspectedHour.temp_f, unit)}°
                                    {unit}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] uppercase text-[var(--text-muted)]">Precip</div>
                                <div className="mt-0.5 font-mono font-semibold text-[var(--status-info)]">
                                    {Math.round(inspectedHour.precip_prob_pct ?? 0)}% ·{" "}
                                    {toUnitPrecip(inspectedHour.precip_in ?? 0, unit)}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                    Wind / Gust
                                </div>
                                <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                    {toUnitWind(inspectedHour.wind_speed_mph ?? 0, unit)}
                                    {typeof inspectedHour.wind_gust_mph === "number"
                                        ? ` / ${toUnitWind(inspectedHour.wind_gust_mph, unit)}`
                                        : ""}{" "}
                                    {toCardinal(inspectedHour.wind_dir_deg)}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] uppercase text-[var(--text-muted)]">Humidity</div>
                                <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                    {Math.round(inspectedHour.humidity_pct ?? 0)}%
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                    Clouds · UV
                                </div>
                                <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                    {Math.round(inspectedHour.cloud_cover_pct ?? 0)}% · UV{" "}
                                    {(inspectedHour.uv_index ?? 0).toFixed(0)}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Metric Switcher Directly Over 24h Curve */}
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            24h Trend
                        </span>
                        <SegmentedControl
                            ariaLabel="Hourly chart metric"
                            value={hourlyMetric}
                            onChange={setHourlyMetric}
                            tone="accent"
                            size="xs"
                            pill
                            options={[
                                { value: "temp", label: "Temp" },
                                { value: "precip", label: "Precip" },
                                { value: "wind", label: "Wind" },
                                { value: "uv", label: "UV" },
                                { value: "humidity", label: "Hum" },
                            ]}
                        />
                    </div>

                    {/* Multi-Metric 24h Curve */}
                    <div className="h-[136px] w-full pt-1">
                        <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart
                                data={hourlyChartData}
                                margin={{ top: 8, right: 8, left: -20, bottom: 0 }}
                            >
                                <defs>
                                    <linearGradient id="sentinelWeatherGrad" x1="0" y1="0" x2="0" y2="1">
                                        <stop
                                            offset="0%"
                                            stopColor={
                                                hourlyMetric === "precip"
                                                    ? "var(--status-info)"
                                                    : hourlyMetric === "wind"
                                                      ? "var(--chart-3)"
                                                      : hourlyMetric === "uv"
                                                        ? "var(--status-warn)"
                                                        : hourlyMetric === "humidity"
                                                          ? "var(--chart-4)"
                                                          : "var(--accent)"
                                            }
                                            stopOpacity={0.38}
                                        />
                                        <stop
                                            offset="100%"
                                            stopColor={
                                                hourlyMetric === "precip"
                                                    ? "var(--status-info)"
                                                    : hourlyMetric === "wind"
                                                      ? "var(--chart-3)"
                                                      : hourlyMetric === "uv"
                                                        ? "var(--status-warn)"
                                                        : hourlyMetric === "humidity"
                                                          ? "var(--chart-4)"
                                                          : "var(--accent)"
                                            }
                                            stopOpacity={0.02}
                                        />
                                    </linearGradient>
                                </defs>
                                <XAxis
                                    dataKey="label"
                                    interval={3}
                                    tick={{ fontSize: 10, fill: "var(--text-muted)" }}
                                    axisLine={false}
                                    tickLine={false}
                                />
                                <YAxis
                                    domain={
                                        hourlyMetric === "precip" || hourlyMetric === "humidity"
                                            ? [0, 100]
                                            : hourlyMetric === "uv"
                                              ? [0, 11]
                                              : ["dataMin - 2", "dataMax + 2"]
                                    }
                                    tick={{ fontSize: 10, fill: "var(--text-muted)" }}
                                    axisLine={false}
                                    tickLine={false}
                                    tickFormatter={(v: number) =>
                                        hourlyMetric === "temp"
                                            ? `${v}°`
                                            : hourlyMetric === "precip" || hourlyMetric === "humidity"
                                              ? `${v}%`
                                              : `${v}`
                                    }
                                />
                                <Tooltip
                                    contentStyle={{
                                        background: "var(--bg-surface)",
                                        border: "1px solid var(--border-strong)",
                                        borderRadius: "12px",
                                        fontSize: "12px",
                                    }}
                                    formatter={(val: unknown, name: unknown) => {
                                        if (name === "temp") return [`${String(val)}°${unit}`, "Temp"];
                                        if (name === "feelsLike")
                                            return [`${String(val)}°${unit}`, "Feels Like"];
                                        if (name === "precipProb") return [`${String(val)}%`, "Chance"];
                                        if (name === "wind") return [`${String(val)} ${speedUnit}`, "Wind"];
                                        if (name === "gust") return [`${String(val)} ${speedUnit}`, "Gusts"];
                                        if (name === "uv") return [String(val), "UV Index"];
                                        if (name === "humidity") return [`${String(val)}%`, "Humidity"];
                                        return [String(val), String(name)];
                                    }}
                                />

                                {hourlyMetric === "temp" && (
                                    <>
                                        <Area
                                            type="monotone"
                                            dataKey="temp"
                                            stroke="var(--accent)"
                                            strokeWidth={2.3}
                                            fill="url(#sentinelWeatherGrad)"
                                            isAnimationActive={false}
                                        />
                                        <Line
                                            type="monotone"
                                            dataKey="feelsLike"
                                            stroke="var(--text-muted)"
                                            strokeWidth={1.5}
                                            strokeDasharray="4 4"
                                            dot={false}
                                            isAnimationActive={false}
                                        />
                                    </>
                                )}
                                {hourlyMetric === "precip" && (
                                    <Area
                                        type="monotone"
                                        dataKey="precipProb"
                                        stroke="var(--status-info)"
                                        strokeWidth={2.3}
                                        fill="url(#sentinelWeatherGrad)"
                                        isAnimationActive={false}
                                    />
                                )}
                                {hourlyMetric === "wind" && (
                                    <>
                                        <Area
                                            type="monotone"
                                            dataKey="wind"
                                            stroke="var(--chart-3)"
                                            strokeWidth={2.3}
                                            fill="url(#sentinelWeatherGrad)"
                                            isAnimationActive={false}
                                        />
                                        <Line
                                            type="monotone"
                                            dataKey="gust"
                                            stroke="var(--status-warn)"
                                            strokeWidth={1.6}
                                            strokeDasharray="4 4"
                                            dot={false}
                                            isAnimationActive={false}
                                        />
                                    </>
                                )}
                                {hourlyMetric === "uv" && (
                                    <Area
                                        type="monotone"
                                        dataKey="uv"
                                        stroke="var(--status-warn)"
                                        strokeWidth={2.3}
                                        fill="url(#sentinelWeatherGrad)"
                                        isAnimationActive={false}
                                    />
                                )}
                                {hourlyMetric === "humidity" && (
                                    <Area
                                        type="monotone"
                                        dataKey="humidity"
                                        stroke="var(--chart-4)"
                                        strokeWidth={2.3}
                                        fill="url(#sentinelWeatherGrad)"
                                        isAnimationActive={false}
                                    />
                                )}
                            </ComposedChart>
                        </ResponsiveContainer>
                    </div>
                </section>
            )}

            {/* Seamless Live Radar Preview (Synced to Selected Location) */}
            {activeConfigured && (
                <section className="sentinel-surface-card space-y-3 rounded-3xl p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                        <div className="flex min-w-0 items-center gap-2">
                            <Radio className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <h2 className="truncate text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                Live Radar
                                <span className="hidden font-semibold sm:inline"> · {activeLabel}</span>
                            </h2>
                        </div>
                        <Link
                            to="/radar"
                            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 px-3 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                            <Expand className="h-3.5 w-3.5 shrink-0" />
                            <span>Full Screen</span>
                        </Link>
                    </div>

                    <LiveWeatherRadar
                        variant="hero"
                        initialZoom={8}
                        fullscreenOpen={radarFullscreen}
                        onFullscreenChange={setRadarFullscreen}
                        centerOverride={radarCenterOverride}
                    />
                </section>
            )}

            {/* Outdoor & Home Activity Readiness Strip */}
            {forecast && <ActivityReadinessStrip forecast={forecast} unit={unit} />}

            {/* 10-Day Forecast + Precision Meteorological Bento Grid */}
            {forecast && (
                <div className="grid gap-4 lg:grid-cols-12">
                    {/* 10-Day Extended Forecast with Temperature-Spectrum Bars & Current-Temp Marker */}
                    <section className="sentinel-surface-card space-y-2 rounded-3xl p-4 sm:p-5 lg:col-span-6">
                        <div className="flex items-center justify-between pb-1">
                            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                10-Day Forecast
                            </h2>
                        </div>

                        <div className="divide-y divide-[var(--border-subtle)]/55">
                            {tenDay.map((d, idx) => {
                                const info = describeWmoCode(d.weather_code);
                                const DayIcon = info.Icon;
                                const dayTitle = formatDayShort(d.date, idx);
                                const lo = toUnitTemp(d.temp_min_f, unit);
                                const hi = toUnitTemp(d.temp_max_f, unit);
                                const span = tenDayRange.max - tenDayRange.min;
                                const leftPct = ((lo - tenDayRange.min) / span) * 100;
                                const widthPct = Math.max(8, ((hi - lo) / span) * 100);
                                const currentDotPct =
                                    idx === 0 && cur
                                        ? Math.max(
                                              leftPct,
                                              Math.min(
                                                  leftPct + widthPct,
                                                  ((toUnitTemp(cur.temp_f, unit) - tenDayRange.min) / span) *
                                                      100,
                                              ),
                                          )
                                        : null;
                                const precipProb = Math.round(d.precip_prob_max_pct ?? 0);
                                const hasSnow = (d.snowfall_sum_in ?? 0) >= 0.05;
                                const isOpen = expandedDay === d.date;
                                const dayHours = isOpen
                                    ? hourly48.filter((h) => h.time.startsWith(d.date))
                                    : [];

                                return (
                                    <div key={d.date} className="py-1.5">
                                        <button
                                            type="button"
                                            onClick={() => setExpandedDay(isOpen ? null : d.date)}
                                            className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1.5 text-left transition hover:bg-[var(--bg-subtle)]/60"
                                        >
                                            <div className="w-[68px] shrink-0">
                                                <div className="text-[13px] font-bold text-[var(--text-primary)]">
                                                    {dayTitle.main}
                                                </div>
                                                <div className="text-[10.5px] text-[var(--text-muted)]">
                                                    {dayTitle.sub}
                                                </div>
                                            </div>

                                            <div className="flex w-[54px] shrink-0 items-center gap-1">
                                                <DayIcon className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" />
                                                <span className="font-mono text-[10.5px] font-bold text-[var(--status-info)]">
                                                    {precipProb >= 15 ? `${precipProb}%` : ""}
                                                </span>
                                            </div>

                                            <span className="w-8 shrink-0 text-right font-mono text-xs text-[var(--text-muted)] tabular-nums">
                                                {lo}°
                                            </span>

                                            <div className="relative h-2 min-w-0 flex-1 rounded-full bg-[var(--bg-subtle)]">
                                                <div
                                                    className="absolute inset-y-0 rounded-full"
                                                    style={{
                                                        left: `${leftPct}%`,
                                                        width: `${widthPct}%`,
                                                        background: buildTempBarGradient(
                                                            d.temp_min_f,
                                                            d.temp_max_f,
                                                        ),
                                                    }}
                                                />
                                                {currentDotPct !== null && (
                                                    <span
                                                        className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] bg-white shadow"
                                                        style={{ left: `${currentDotPct}%` }}
                                                        title={`Now: ${cur ? toUnitTemp(cur.temp_f, unit) : ""}°`}
                                                    />
                                                )}
                                            </div>

                                            <span className="w-8 shrink-0 font-mono text-xs font-bold text-[var(--text-primary)] tabular-nums">
                                                {hi}°
                                            </span>
                                        </button>

                                        {isOpen && (
                                            <div className="mt-1.5 space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/60 bg-[var(--bg-subtle)]/45 p-3 text-xs">
                                                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                                    <div>
                                                        <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                            Condition
                                                        </div>
                                                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                                                            {info.label}
                                                        </div>
                                                        {typeof d.feels_like_max_f === "number" &&
                                                            typeof d.feels_like_min_f === "number" && (
                                                                <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                                    Feels{" "}
                                                                    {toUnitTemp(d.feels_like_min_f, unit)}° /{" "}
                                                                    {toUnitTemp(d.feels_like_max_f, unit)}°
                                                                </div>
                                                            )}
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                            Precipitation
                                                        </div>
                                                        <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                                            {toUnitPrecip(d.precip_sum_in ?? 0, unit)}
                                                        </div>
                                                        <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                            {hasSnow ? (
                                                                <span className="inline-flex items-center gap-0.5 text-[var(--status-info)]">
                                                                    <Snowflake className="h-3 w-3" />
                                                                    {toUnitPrecip(
                                                                        d.snowfall_sum_in ?? 0,
                                                                        unit,
                                                                    )}{" "}
                                                                    snow
                                                                </span>
                                                            ) : typeof d.precip_hours === "number" &&
                                                              d.precip_hours > 0 ? (
                                                                `${d.precip_hours.toFixed(0)}h wet`
                                                            ) : (
                                                                "Mostly dry"
                                                            )}
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                            Wind · Gusts
                                                        </div>
                                                        <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                                            {typeof d.wind_speed_max_mph === "number"
                                                                ? `${toUnitWind(d.wind_speed_max_mph, unit)} ${speedUnit}`
                                                                : "—"}
                                                        </div>
                                                        <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                            {typeof d.wind_gust_max_mph === "number"
                                                                ? `Gusts ${toUnitWind(d.wind_gust_max_mph, unit)} · ${toCardinal(d.wind_dir_dominant_deg)}`
                                                                : toCardinal(d.wind_dir_dominant_deg)}
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                            Sun · UV
                                                        </div>
                                                        <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                                                            {formatIsoClock(d.sunrise)} –{" "}
                                                            {formatIsoClock(d.sunset)}
                                                        </div>
                                                        <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                            UV{" "}
                                                            {typeof d.uv_index_max === "number"
                                                                ? d.uv_index_max.toFixed(0)
                                                                : "—"}{" "}
                                                            ·{" "}
                                                            {formatDurationHM(
                                                                d.sunshine_seconds ?? d.daylight_seconds,
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>

                                                {dayHours.length > 0 && (
                                                    <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-t border-[var(--border-subtle)]/50 pt-2">
                                                        {dayHours
                                                            .filter((_, i) => i % 2 === 0)
                                                            .map((dh) => {
                                                                const dhc = describeWmoCode(dh.weather_code);
                                                                const DhIcon =
                                                                    !dh.is_day && dh.weather_code <= 1
                                                                        ? Moon
                                                                        : dhc.Icon;
                                                                return (
                                                                    <div
                                                                        key={dh.time}
                                                                        className="flex w-[52px] shrink-0 flex-col items-center gap-1 rounded-xl bg-[var(--bg-surface)]/70 py-1.5 text-center"
                                                                    >
                                                                        <span className="text-[9.5px] text-[var(--text-muted)]">
                                                                            {formatHourShort(dh.time, 1)}
                                                                        </span>
                                                                        <DhIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                                        <span className="font-mono text-[11px] font-bold text-[var(--text-primary)]">
                                                                            {toUnitTemp(dh.temp_f, unit)}°
                                                                        </span>
                                                                    </div>
                                                                );
                                                            })}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </section>

                    {/* Precision Meteorological Instruments Bento Grid */}
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:col-span-6">
                        <WindCompassCard
                            windSpeedMph={cur?.wind_speed_mph ?? 0}
                            windGustMph={cur?.wind_gust_mph}
                            windDirDeg={cur?.wind_dir_deg}
                            unit={unit}
                        />

                        <BarometerGaugeCard
                            pressureInhg={cur?.pressure_inhg}
                            pressureHpa={cur?.pressure_hpa}
                            trend={effectivePressureTrend}
                        />

                        <AirQualityCard airQuality={forecast.air_quality} />

                        <SolarMoonCard
                            sunrise={today?.sunrise}
                            sunset={today?.sunset}
                            daylightSeconds={today?.daylight_seconds}
                            fetchedAt={forecast.fetched_at}
                        />

                        <HumidityComfortCard
                            humidityPct={cur?.humidity_pct ?? 0}
                            dewPointF={cur?.dew_point_f}
                            unit={unit}
                        />

                        <UvVisibilityCard
                            uvIndex={cur?.uv_index}
                            peakUv={peakUvToday.value}
                            peakUvClock={peakUvToday.clock}
                            visibilityMi={cur?.visibility_mi}
                            cloudCoverPct={cur?.cloud_cover_pct}
                            precipIn={cur?.precip_in}
                            unit={unit}
                        />
                    </div>
                </div>
            )}

            {/* Personal Weather Station (PWS) Local Aggregation Hub */}
            {isViewingHome && (
                <section className="sentinel-surface-card space-y-3.5 rounded-3xl p-4 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5">
                            <span
                                className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                                    usingLocalStation
                                        ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                        : "bg-[var(--accent-soft)] text-[var(--accent)]"
                                }`}
                            >
                                <Zap className="h-4.5 w-4.5" />
                            </span>
                            <div>
                                <div className="flex items-center gap-2">
                                    <h2 className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                        Local Personal Weather Station
                                    </h2>
                                    {usingLocalStation ? (
                                        <span className="rounded-full bg-[var(--status-ok-bg)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--status-ok)]">
                                            Live Aggregating
                                        </span>
                                    ) : (
                                        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                                            Ready to Plug In
                                        </span>
                                    )}
                                </div>
                                <p className="text-[11.5px] text-[var(--text-muted)]">
                                    {usingLocalStation
                                        ? `${localStation?.station_name} (${localStation?.station_type}) · Updated ${localStation?.age_seconds ?? 0}s ago`
                                        : "Auto-aggregates WeatherFlow Tempest, Ecowitt, Ambient Weather & HomeKit outdoor sensors"}
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center gap-2">
                            {localStation && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={clearStationMut.isPending}
                                    onClick={() => clearStationMut.mutate()}
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    Clear
                                </Button>
                            )}
                            <Button variant="secondary" size="sm" onClick={() => setPwsGuideOpen((v) => !v)}>
                                {pwsGuideOpen ? "Hide Setup" : "Connect Station"}
                            </Button>
                        </div>
                    </div>

                    {localStation && (
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
                            {typeof localStation.temp_f === "number" && (
                                <div className="rounded-2xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        Backyard Temp
                                    </div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                        {toUnitTempPrecise(localStation.temp_f, unit)}°{unit}
                                    </div>
                                </div>
                            )}
                            {typeof localStation.humidity_pct === "number" && (
                                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Humidity</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                        {Math.round(localStation.humidity_pct)}%
                                    </div>
                                </div>
                            )}
                            {typeof localStation.pressure_inhg === "number" && (
                                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Barometer</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                        {localStation.pressure_inhg.toFixed(2)} inHg
                                    </div>
                                </div>
                            )}
                            {typeof localStation.wind_speed_mph === "number" && (
                                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Wind / Gust</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                        {toUnitWind(localStation.wind_speed_mph, unit)}
                                        {typeof localStation.wind_gust_mph === "number"
                                            ? ` / ${toUnitWind(localStation.wind_gust_mph, unit)}`
                                            : ""}
                                    </div>
                                </div>
                            )}
                            {typeof localStation.rain_daily_in === "number" && (
                                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Daily Rain</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                        {localStation.rain_daily_in.toFixed(2)} in
                                    </div>
                                </div>
                            )}
                            {typeof localStation.solar_radiation_wm2 === "number" && (
                                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Solar</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                        {Math.round(localStation.solar_radiation_wm2)} W/m²
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {pwsGuideOpen && (
                        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-4 text-xs">
                            <div className="grid gap-2.5 sm:grid-cols-3">
                                <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 p-3">
                                    <div className="font-bold text-[var(--text-primary)]">
                                        Ecowitt / Ambient Weather
                                    </div>
                                    <p className="mt-1 leading-relaxed text-[var(--text-muted)]">
                                        Point your gateway&apos;s Custom Server directly to Sentinel using the
                                        Ecowitt protocol — Sentinel parses{" "}
                                        <code className="font-mono">tempf</code>,{" "}
                                        <code className="font-mono">baromrelin</code>,{" "}
                                        <code className="font-mono">windspeedmph</code>, and{" "}
                                        <code className="font-mono">dailyrainin</code> natively.
                                    </p>
                                </div>
                                <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 p-3">
                                    <div className="font-bold text-[var(--text-primary)]">
                                        WeatherFlow Tempest
                                    </div>
                                    <p className="mt-1 leading-relaxed text-[var(--text-muted)]">
                                        POST JSON readings (local UDP bridge or webhook) with{" "}
                                        <code className="font-mono">temp_f</code>,{" "}
                                        <code className="font-mono">pressure_hpa</code>,{" "}
                                        <code className="font-mono">wind_speed_mph</code>, and{" "}
                                        <code className="font-mono">uv_index</code>.
                                    </p>
                                </div>
                                <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 p-3">
                                    <div className="font-bold text-[var(--text-primary)]">
                                        DIY ESP32 / Pi / HomeKit Sensors
                                    </div>
                                    <p className="mt-1 leading-relaxed text-[var(--text-muted)]">
                                        Build your own (ESP32 + BME280/SHT45/Anemometer) and POST JSON with{" "}
                                        <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>
                                        , or pair any HomeKit/Matter outdoor sensor for automatic aggregation.
                                    </p>
                                </div>
                            </div>

                            <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                {`curl -X POST "${ingestUrl}" \\
  -H "Authorization: Bearer YOUR_SENTINEL_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"station_name":"Backyard ESP32","station_type":"DIY BME280","temp_f":46.2,"humidity_pct":62,"pressure_hpa":1016.4,"wind_speed_mph":7.5,"rain_daily_in":0.02}'`}
                            </pre>

                            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3 py-2">
                                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[var(--accent)]">
                                    POST
                                </span>
                                <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--text-primary)]">
                                    {ingestUrl}
                                </code>
                                <button
                                    type="button"
                                    onClick={() => void handleCopyIngestUrl()}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                                >
                                    {copiedUrl ? (
                                        <>
                                            <Check className="h-3 w-3 text-[var(--status-ok)]" />
                                            Copied
                                        </>
                                    ) : (
                                        <>
                                            <Copy className="h-3 w-3" />
                                            Copy URL
                                        </>
                                    )}
                                </button>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    disabled={simulateStationMut.isPending}
                                    onClick={() => simulateStationMut.mutate()}
                                >
                                    Send Test Reading
                                </Button>
                            </div>
                        </div>
                    )}
                </section>
            )}
        </div>
    );
}
