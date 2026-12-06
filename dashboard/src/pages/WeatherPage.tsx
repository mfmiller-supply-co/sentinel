import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    ArrowDown,
    ArrowRight,
    ArrowUp,
    Check,
    ChevronDown,
    ChevronUp,
    Cloud,
    CloudDrizzle,
    CloudSun,
    Compass,
    Copy,
    Droplets,
    Expand,
    Eye,
    Gauge,
    LocateFixed,
    MapPin,
    Moon,
    Radio,
    RefreshCw,
    Search,
    Sun,
    Sunrise,
    Sunset,
    Trash2,
    Wind,
    Zap,
} from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type WeatherAlertItem } from "../api/client";
import { LiveWeatherRadar } from "../components/LiveWeatherRadar";
import { RollingNumber } from "../components/RollingNumber";
import { Button, SegmentedControl } from "../components/ui";
import {
    describeWmoCode,
    searchWeatherLocations,
    useLocalWeather,
    type GeocodingMatch,
} from "../hooks/useLocalWeather";
import { toast } from "../store/toastStore";
import { useUiStore, type WeatherLocationPref } from "../store/uiStore";

function toUnitTemp(tempF: number, unit: "F" | "C"): number {
    return unit === "C" ? Math.round(((tempF - 32) * 5) / 9) : Math.round(tempF);
}

function toUnitTempPrecise(tempF: number, unit: "F" | "C"): number {
    const val = unit === "C" ? ((tempF - 32) * 5) / 9 : tempF;
    return Math.round(val * 10) / 10;
}

function toUnitWind(mph: number, unit: "F" | "C"): number {
    return unit === "C" ? Math.round(mph * 1.60934) : Math.round(mph);
}

function toCardinal(deg?: number | null): string {
    if (typeof deg !== "number" || !Number.isFinite(deg)) return "—";
    const dirs = [
        "N",
        "NNE",
        "NE",
        "ENE",
        "E",
        "ESE",
        "SE",
        "SSE",
        "S",
        "SSW",
        "SW",
        "WSW",
        "W",
        "WNW",
        "NW",
        "NNW",
    ];
    const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
    return dirs[idx] ?? "N";
}

function describeAqi(aqi?: number | null): { label: string; color: string; pct: number } {
    if (typeof aqi !== "number" || !Number.isFinite(aqi)) {
        return { label: "Unavailable", color: "#94a3b8", pct: 0 };
    }
    const pct = Math.max(4, Math.min(100, (aqi / 200) * 100));
    if (aqi <= 50) return { label: "Good", color: "#22c55e", pct };
    if (aqi <= 100) return { label: "Moderate", color: "#eab308", pct };
    if (aqi <= 150) return { label: "Sensitive Groups", color: "#f97316", pct };
    if (aqi <= 200) return { label: "Unhealthy", color: "#ef4444", pct };
    return { label: "Very Unhealthy", color: "#a855f7", pct };
}

function describeUv(uv?: number | null): { label: string; color: string; pct: number } {
    if (typeof uv !== "number" || !Number.isFinite(uv)) {
        return { label: "—", color: "#94a3b8", pct: 0 };
    }
    const pct = Math.max(4, Math.min(100, (uv / 11) * 100));
    if (uv < 3) return { label: "Low", color: "#22c55e", pct };
    if (uv < 6) return { label: "Moderate", color: "#eab308", pct };
    if (uv < 8) return { label: "High", color: "#f97316", pct };
    if (uv < 11) return { label: "Very High", color: "#ef4444", pct };
    return { label: "Extreme", color: "#a855f7", pct };
}

function describeDewPoint(dpF?: number | null): string {
    if (typeof dpF !== "number" || !Number.isFinite(dpF)) return "—";
    if (dpF < 35) return "Very dry, crisp air";
    if (dpF < 50) return "Dry & comfortable";
    if (dpF < 60) return "Comfortable";
    if (dpF < 66) return "Slightly humid";
    if (dpF < 72) return "Muggy";
    return "Oppressive humidity";
}

function formatIsoClock(iso?: string | null): string {
    if (!iso) return "—";
    const parsed = new Date(iso);
    if (!Number.isFinite(parsed.getTime())) return "—";
    return parsed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatHourShort(iso: string, idx: number): string {
    if (idx === 0) return "Now";
    const parsed = new Date(iso);
    if (!Number.isFinite(parsed.getTime())) return iso.slice(11, 16);
    return parsed.toLocaleTimeString([], { hour: "numeric" });
}

function formatDayShort(dateStr: string, idx: number): { main: string; sub: string } {
    const parsed = new Date(`${dateStr}T12:00:00`);
    const sub = parsed.toLocaleDateString([], { month: "short", day: "numeric" });
    if (idx === 0) return { main: "Today", sub };
    return { main: parsed.toLocaleDateString([], { weekday: "short" }), sub };
}

function skyAtmosphereGradient(weatherCode: number, isDay: boolean): string {
    if (weatherCode >= 95) {
        return "linear-gradient(140deg, #1e1b4b 0%, #312e81 48%, #0f172a 100%)";
    }
    if (weatherCode >= 71 && weatherCode <= 77) {
        return isDay
            ? "linear-gradient(140deg, #334155 0%, #475569 52%, #1e293b 100%)"
            : "linear-gradient(140deg, #0f172a 0%, #1e293b 52%, #334155 100%)";
    }
    if ((weatherCode >= 51 && weatherCode <= 67) || (weatherCode >= 80 && weatherCode <= 82)) {
        return isDay
            ? "linear-gradient(140deg, #1e3a5f 0%, #334155 55%, #0f172a 100%)"
            : "linear-gradient(140deg, #0b1221 0%, #1e293b 55%, #0f172a 100%)";
    }
    if (!isDay) {
        return "linear-gradient(140deg, #0b132b 0%, #1c2541 50%, #0f172a 100%)";
    }
    if (weatherCode <= 1) {
        return "linear-gradient(140deg, #0369a1 0%, #0284c7 45%, #1e3a8a 100%)";
    }
    if (weatherCode <= 3) {
        return "linear-gradient(140deg, #0c4a6e 0%, #1d4ed8 52%, #1e293b 100%)";
    }
    return "linear-gradient(140deg, #334155 0%, #1e293b 58%, #0f172a 100%)";
}

function SolarArcWidget({
    sunrise,
    sunset,
    daylightSeconds,
    fetchedAt,
}: {
    sunrise?: string | null;
    sunset?: string | null;
    daylightSeconds?: number | null;
    fetchedAt: string;
}) {
    const progress = useMemo(() => {
        if (!sunrise || !sunset) return 0.5;
        const sr = Date.parse(sunrise);
        const ss = Date.parse(sunset);
        const now = Date.parse(fetchedAt);
        if (!Number.isFinite(sr) || !Number.isFinite(ss) || !Number.isFinite(now) || ss <= sr) {
            return 0.5;
        }
        return Math.max(0, Math.min(1, (now - sr) / (ss - sr)));
    }, [fetchedAt, sunrise, sunset]);

    // Quadratic bezier arc from (12, 56) through (100, -10) to (188, 56)
    const t = progress;
    const oneMinus = 1 - t;
    const sunX = oneMinus * oneMinus * 12 + 2 * oneMinus * t * 100 + t * t * 188;
    const sunY = oneMinus * oneMinus * 56 + 2 * oneMinus * t * -10 + t * t * 56;
    const daylightHrs =
        typeof daylightSeconds === "number" && Number.isFinite(daylightSeconds)
            ? `${Math.floor(daylightSeconds / 3600)}h ${Math.round((daylightSeconds % 3600) / 60)}m`
            : "—";

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <Sun className="h-3.5 w-3.5 text-amber-400" />
                    Daylight
                </span>
                <span className="font-mono text-[var(--text-secondary)]">{daylightHrs}</span>
            </div>

            <svg viewBox="0 0 200 68" className="my-1 h-16 w-full overflow-visible">
                <line
                    x1="8"
                    y1="56"
                    x2="192"
                    y2="56"
                    stroke="currentColor"
                    strokeOpacity="0.18"
                    strokeDasharray="3 4"
                    strokeWidth="1"
                />
                <path
                    d="M 12 56 Q 100 -10 188 56"
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity="0.2"
                    strokeWidth="2.5"
                />
                <path
                    d="M 12 56 Q 100 -10 188 56"
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="2.5"
                    strokeDasharray="220"
                    strokeDashoffset={220 * (1 - progress)}
                    strokeLinecap="round"
                />
                <circle cx={sunX} cy={sunY} r="7" fill="rgba(251, 191, 36, 0.28)" />
                <circle cx={sunX} cy={sunY} r="4.2" fill="#fbbf24" stroke="#ffffff" strokeWidth="1.5" />
            </svg>

            <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-1 text-[var(--text-secondary)]">
                    <Sunrise className="h-3.5 w-3.5 text-amber-400" />
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {formatIsoClock(sunrise)}
                    </span>
                </div>
                <div className="flex items-center gap-1 text-[var(--text-secondary)]">
                    <Sunset className="h-3.5 w-3.5 text-orange-400" />
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {formatIsoClock(sunset)}
                    </span>
                </div>
            </div>
        </div>
    );
}

function WindCompassCard({
    windSpeedMph,
    windGustMph,
    windDirDeg,
    unit,
}: {
    windSpeedMph: number;
    windGustMph?: number | null;
    windDirDeg?: number | null;
    unit: "F" | "C";
}) {
    const speed = toUnitWind(windSpeedMph, unit);
    const gust = typeof windGustMph === "number" ? toUnitWind(windGustMph, unit) : null;
    const speedUnit = unit === "C" ? "km/h" : "mph";
    const rot = typeof windDirDeg === "number" && Number.isFinite(windDirDeg) ? windDirDeg : 0;

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <Wind className="h-3.5 w-3.5 text-sky-400" />
                    Wind
                </span>
                <span className="font-mono text-[var(--text-secondary)]">{toCardinal(windDirDeg)}</span>
            </div>

            <div className="flex items-center justify-between gap-3 py-1">
                <div>
                    <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                        <RollingNumber value={speed} />{" "}
                        <span className="text-xs font-medium text-[var(--text-muted)]">{speedUnit}</span>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                        {gust !== null ? `Gusts up to ${gust} ${speedUnit}` : "Steady surface wind"}
                    </p>
                </div>

                <div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60">
                    <span className="absolute top-0.5 text-[8px] font-bold text-[var(--text-muted)]">N</span>
                    <span className="absolute right-1 text-[8px] font-bold text-[var(--text-muted)]">E</span>
                    <span className="absolute bottom-0.5 text-[8px] font-bold text-[var(--text-muted)]">
                        S
                    </span>
                    <span className="absolute left-1 text-[8px] font-bold text-[var(--text-muted)]">W</span>
                    <div
                        className="flex h-8 w-8 items-center justify-center transition-transform duration-500"
                        style={{ transform: `rotate(${rot}deg)` }}
                    >
                        <Compass className="h-5 w-5 text-sky-400" />
                    </div>
                </div>
            </div>
        </div>
    );
}

function AlertBanner({ alerts }: { alerts: WeatherAlertItem[] }) {
    const [expanded, setExpanded] = useState(false);
    const first = alerts[0];
    if (!first) return null;

    return (
        <div className="rounded-2xl border border-amber-400/50 bg-amber-950/65 text-amber-100 shadow-lg backdrop-blur-md">
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
            >
                <div className="flex min-w-0 items-center gap-2.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                            <span>{first.event}</span>
                            {alerts.length > 1 && (
                                <span className="rounded-full bg-amber-400/20 px-1.5 py-0.2 text-[10px]">
                                    +{alerts.length - 1} more
                                </span>
                            )}
                        </div>
                        <p className="truncate text-[12.5px] text-amber-50/95">{first.headline}</p>
                    </div>
                </div>
                {expanded ? (
                    <ChevronUp className="h-4 w-4 shrink-0 text-amber-300" />
                ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-amber-300" />
                )}
            </button>

            {expanded && (
                <div className="space-y-3 border-t border-amber-400/25 px-4 py-3 text-xs">
                    {alerts.map((a) => (
                        <div key={a.id} className="space-y-1">
                            <div className="font-bold text-amber-300">{a.event}</div>
                            {a.area_desc && (
                                <p className="text-[11px] text-amber-200/80">Areas: {a.area_desc}</p>
                            )}
                            {a.description && (
                                <p className="whitespace-pre-line leading-relaxed text-amber-50/90">
                                    {a.description}
                                </p>
                            )}
                            {a.instruction && (
                                <p className="rounded-xl bg-black/30 p-2.5 font-medium text-white">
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
    const { location, configured } = useLocalWeather();
    const setWeatherLocationStore = useUiStore((s) => s.setWeatherLocation);
    const setWeatherLocation = (next: WeatherLocationPref) => {
        setWeatherLocationStore(next);
        qc.setQueryData(["preference", "home_location"], next);
        void api.putPreference("home_location", next).catch(() => {});
    };

    const [radarFullscreen, setRadarFullscreen] = useState(false);
    const [editingLoc, setEditingLoc] = useState(!configured);
    const [locQuery, setLocQuery] = useState("");
    const [locMatches, setLocMatches] = useState<GeocodingMatch[]>([]);
    const [locSearching, setLocSearching] = useState(false);
    const [locError, setLocError] = useState<string | null>(null);
    const [expandedDay, setExpandedDay] = useState<string | null>(null);
    const [pwsGuideOpen, setPwsGuideOpen] = useState(false);
    const [copiedUrl, setCopiedUrl] = useState(false);

    const {
        data: forecast,
        isLoading,
        isFetching,
        refetch,
    } = useQuery({
        queryKey: ["weather-full-forecast", location.latitude.toFixed(3), location.longitude.toFixed(3)],
        queryFn: () => api.getWeatherForecast(location.latitude, location.longitude),
        enabled: configured,
        staleTime: 3 * 60_000,
        refetchInterval: 5 * 60_000,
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
                    unit: location.unit,
                });
                setEditingLoc(false);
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

    const unit = location.unit;
    const cur = forecast?.current;
    const reg = forecast?.regional_current;
    const today = forecast?.daily[0];
    const cond = describeWmoCode(cur?.weather_code ?? 0);
    const CondIcon = cur && !cur.is_day && cur.weather_code <= 1 ? Moon : cond.Icon;

    const hourly24 = useMemo(() => (forecast?.hourly ?? []).slice(0, 24), [forecast?.hourly]);
    const hourlyChartData = useMemo(
        () =>
            hourly24.map((h, idx) => ({
                label: formatHourShort(h.time, idx),
                temp: toUnitTemp(h.temp_f, unit),
                precipProb: Math.round(h.precip_prob_pct ?? 0),
            })),
        [hourly24, unit],
    );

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

    const aqiInfo = describeAqi(forecast?.air_quality?.us_aqi);
    const uvInfo = describeUv(cur?.uv_index);
    const localStation = forecast?.local_station;
    const usingLocalStation = Boolean(localStation?.is_fresh);

    return (
        <div className="w-full space-y-4 pb-6">
            {/* Full-Bleed Atmospheric Sky Hero */}
            <section
                className="relative overflow-hidden rounded-3xl border border-white/12 p-5 text-white shadow-xl sm:p-6"
                style={{
                    background: skyAtmosphereGradient(cur?.weather_code ?? 0, cur?.is_day ?? true),
                }}
            >
                <div
                    className="pointer-events-none absolute -top-20 -right-16 h-64 w-64 rounded-full opacity-35 blur-3xl"
                    style={{
                        background:
                            cur?.is_day === false
                                ? "radial-gradient(circle, #818cf8 0%, transparent 70%)"
                                : "radial-gradient(circle, #38bdf8 0%, transparent 70%)",
                    }}
                />

                {/* Top Action Bar */}
                <div className="relative z-10 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setEditingLoc((v) => !v)}
                            className="inline-flex min-h-[36px] min-w-0 cursor-pointer items-center gap-1.5 rounded-full border border-white/20 bg-black/25 px-3 py-1 text-xs font-semibold text-white backdrop-blur-md transition hover:bg-black/40"
                        >
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                            <span className="truncate">{location.label}</span>
                            <span className="text-white/60">· Change</span>
                        </button>

                        {usingLocalStation ? (
                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-400/45 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-emerald-200 backdrop-blur-md">
                                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                                {localStation?.station_name} · Live
                            </span>
                        ) : (
                            <span className="hidden shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-black/20 px-2.5 py-1 text-[11px] font-medium text-white/80 sm:inline-flex">
                                <Radio className="h-3 w-3 text-sky-300" />
                                NOAA NEXRAD · Open-Meteo
                            </span>
                        )}
                    </div>

                    <div className="flex items-center gap-2">
                        <SegmentedControl
                            ariaLabel="Temperature unit"
                            value={unit}
                            onChange={(u) => setWeatherLocation({ ...location, unit: u })}
                            tone="accent"
                            size="xs"
                            pill
                            className="w-[78px] shrink-0"
                            options={[
                                { value: "F", label: "°F" },
                                { value: "C", label: "°C" },
                            ]}
                        />
                        <button
                            type="button"
                            onClick={() => void refetch()}
                            aria-label="Refresh weather"
                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/20 bg-black/25 text-white/90 backdrop-blur-md transition hover:bg-black/40"
                        >
                            <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
                        </button>
                        {configured && (
                            <button
                                type="button"
                                onClick={() => setRadarFullscreen(true)}
                                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-xs font-bold text-slate-900 shadow-md transition hover:bg-sky-50 active:scale-95"
                            >
                                <Expand className="h-3.5 w-3.5" />
                                <span>Full-Screen Radar</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* Inline City Picker */}
                {editingLoc && (
                    <div className="relative z-10 mt-4 max-w-md space-y-2 rounded-2xl border border-white/20 bg-black/45 p-3 backdrop-blur-md">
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
                                placeholder="Search city or town (e.g. Boston, Austin)…"
                                className="h-9 min-w-0 flex-1 rounded-xl border border-white/20 bg-black/40 px-3 text-xs text-white placeholder:text-white/50"
                            />
                            <button
                                type="button"
                                disabled={locSearching}
                                onClick={() => void handleSearchCity()}
                                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-sky-400 text-slate-950"
                            >
                                <Search className="h-4 w-4" />
                            </button>
                        </div>
                        <button
                            type="button"
                            onClick={handleUseBrowserGeo}
                            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-sky-300 hover:underline"
                        >
                            <LocateFixed className="h-3.5 w-3.5" />
                            Use my current GPS location
                        </button>
                        {locError && <p className="text-[11.5px] text-amber-300">{locError}</p>}
                        {locMatches.length > 0 && (
                            <div className="divide-y divide-white/10 overflow-hidden rounded-xl border border-white/15 bg-black/55">
                                {locMatches.map((m) => (
                                    <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => {
                                            setWeatherLocation({
                                                label: m.admin1 ? `${m.name}, ${m.admin1}` : m.name,
                                                latitude: Number(m.latitude.toFixed(4)),
                                                longitude: Number(m.longitude.toFixed(4)),
                                                unit,
                                            });
                                            setLocMatches([]);
                                            setLocQuery("");
                                            setEditingLoc(false);
                                        }}
                                        className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs text-white hover:bg-white/10"
                                    >
                                        <span className="truncate font-medium">
                                            {m.name}
                                            {m.admin1 ? `, ${m.admin1}` : ""}
                                        </span>
                                        <span className="ml-2 font-mono text-[10.5px] text-white/60">
                                            {m.country_code}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* Main Conditions Readout */}
                {!configured ? (
                    <div className="relative z-10 mt-6 rounded-2xl border border-white/15 bg-black/25 p-5 text-sm text-white/85">
                        Search for your city above or use GPS to unlock live NOAA Doppler radar, 10-day
                        forecast, hourly outlook, air quality, and local weather station aggregation.
                    </div>
                ) : isLoading || !cur ? (
                    <div className="relative z-10 mt-6 space-y-3">
                        <div className="h-16 w-40 animate-pulse rounded-2xl bg-white/15" />
                        <div className="h-6 w-64 animate-pulse rounded-xl bg-white/10" />
                    </div>
                ) : (
                    <div className="relative z-10 mt-5 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
                        <div className="flex items-center gap-4">
                            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-3xl border border-white/20 bg-white/12 backdrop-blur-md sm:h-20 sm:w-20">
                                <CondIcon className="h-9 w-9 text-white sm:h-11 sm:w-11" />
                            </span>
                            <div>
                                <div className="flex items-baseline gap-2.5">
                                    <span className="font-mono text-6xl font-extrabold leading-none tracking-tight tabular-nums sm:text-7xl">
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
                                    <span className="text-lg font-semibold text-white/90 sm:text-xl">
                                        {cond.label}
                                    </span>
                                </div>
                                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/80 sm:text-[13px]">
                                    <span>Feels like {toUnitTemp(cur.feels_like_f, unit)}°</span>
                                    {today && (
                                        <span className="font-mono">
                                            H {toUnitTemp(today.temp_max_f, unit)}° · L{" "}
                                            {toUnitTemp(today.temp_min_f, unit)}°
                                        </span>
                                    )}
                                    {usingLocalStation && reg && (
                                        <span className="rounded-md bg-black/25 px-1.5 py-0.5 font-mono text-[11px] text-emerald-200">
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
                        </div>

                        {/* Quick Hero Pills */}
                        <div className="grid grid-cols-3 gap-2 sm:w-auto">
                            <div className="rounded-2xl border border-white/15 bg-black/22 px-3 py-2 backdrop-blur-md">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-white/65">
                                    Humidity
                                </div>
                                <div className="mt-0.5 font-mono text-base font-bold tabular-nums">
                                    {Math.round(cur.humidity_pct)}%
                                </div>
                            </div>
                            <div className="rounded-2xl border border-white/15 bg-black/22 px-3 py-2 backdrop-blur-md">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-white/65">
                                    Wind
                                </div>
                                <div className="mt-0.5 font-mono text-base font-bold tabular-nums">
                                    {toUnitWind(cur.wind_speed_mph, unit)}{" "}
                                    <span className="text-[10.5px] font-normal text-white/75">
                                        {toCardinal(cur.wind_dir_deg)}
                                    </span>
                                </div>
                            </div>
                            <div className="rounded-2xl border border-white/15 bg-black/22 px-3 py-2 backdrop-blur-md">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-white/65">
                                    AQI
                                </div>
                                <div className="mt-0.5 font-mono text-base font-bold tabular-nums">
                                    {forecast?.air_quality?.us_aqi ?? "—"}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Active NWS Watches & Warnings */}
                {forecast && forecast.alerts.length > 0 && (
                    <div className="relative z-10 mt-4">
                        <AlertBanner alerts={forecast.alerts} />
                    </div>
                )}
            </section>

            {/* Interactive Live Doppler Radar Hero */}
            {configured && (
                <section className="sentinel-surface-card space-y-3 rounded-3xl p-3.5 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                        <div className="flex items-center gap-2.5">
                            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Radio className="h-4.5 w-4.5" />
                            </span>
                            <div>
                                <h2 className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                    Live NOAA NEXRAD Doppler Radar
                                </h2>
                                <p className="text-[11.5px] text-[var(--text-muted)]">
                                    Free real-time WSR-88D precipitation, GOES-East clouds &amp; 25/50 mi
                                    storm rings
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setRadarFullscreen(true)}
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                            <Expand className="h-3.5 w-3.5" />
                            Full Screen
                        </button>
                    </div>

                    <LiveWeatherRadar
                        variant="hero"
                        initialZoom={8}
                        fullscreenOpen={radarFullscreen}
                        onFullscreenChange={setRadarFullscreen}
                    />
                </section>
            )}

            {/* 24-Hour Hourly Forecast Carousel + Temperature Curve */}
            {hourly24.length > 0 && (
                <section className="sentinel-surface-card space-y-3.5 rounded-3xl p-4 sm:p-5">
                    <div className="flex items-center justify-between">
                        <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                            24-Hour Forecast
                        </h2>
                        <span className="text-[11px] text-[var(--text-muted)]">Swipe for hourly outlook</span>
                    </div>

                    <div
                        className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto overflow-y-hidden px-1 pb-1"
                        style={{ touchAction: "pan-x pan-y" }}
                        data-ptr-ignore="true"
                    >
                        {hourly24.map((h, idx) => {
                            const hc = describeWmoCode(h.weather_code);
                            const HIcon = !h.is_day && h.weather_code <= 1 ? Moon : hc.Icon;
                            const prob = Math.round(h.precip_prob_pct ?? 0);
                            return (
                                <div
                                    key={h.time}
                                    className={`flex w-[70px] shrink-0 flex-col items-center justify-between gap-1.5 rounded-2xl border px-2 py-2.5 text-center ${
                                        idx === 0
                                            ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]/55"
                                            : "border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45"
                                    }`}
                                >
                                    <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                                        {formatHourShort(h.time, idx)}
                                    </span>
                                    <HIcon className="h-4.5 w-4.5 text-[var(--accent)]" />
                                    <span className="min-h-[14px] font-mono text-[10px] font-bold text-sky-400">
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
                                </div>
                            );
                        })}
                    </div>

                    <div className="h-[116px] w-full pt-1">
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart
                                data={hourlyChartData}
                                margin={{ top: 8, right: 8, left: -24, bottom: 0 }}
                            >
                                <defs>
                                    <linearGradient id="sentinelWeatherTempGrad" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.38} />
                                        <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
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
                                    domain={["dataMin - 2", "dataMax + 2"]}
                                    tick={{ fontSize: 10, fill: "var(--text-muted)" }}
                                    axisLine={false}
                                    tickLine={false}
                                    tickFormatter={(v: number) => `${v}°`}
                                />
                                <Tooltip
                                    contentStyle={{
                                        background: "var(--bg-surface)",
                                        border: "1px solid var(--border-strong)",
                                        borderRadius: "12px",
                                        fontSize: "12px",
                                    }}
                                    formatter={(val: unknown, name: unknown) =>
                                        name === "temp"
                                            ? [`${String(val)}°${unit}`, "Temp"]
                                            : [`${String(val)}%`, "Precip"]
                                    }
                                />
                                <Area
                                    type="monotone"
                                    dataKey="temp"
                                    stroke="var(--accent)"
                                    strokeWidth={2.2}
                                    fill="url(#sentinelWeatherTempGrad)"
                                    isAnimationActive={false}
                                />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </section>
            )}

            {/* 10-Day Forecast + Telemetry Grid */}
            {forecast && (
                <div className="grid gap-4 lg:grid-cols-12">
                    {/* 10-Day Extended Forecast with Range Bars */}
                    <section className="sentinel-surface-card space-y-2 rounded-3xl p-4 sm:p-5 lg:col-span-6">
                        <div className="flex items-center justify-between pb-1">
                            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                10-Day Forecast
                            </h2>
                            <span className="text-[11px] text-[var(--text-muted)]">
                                Tap a day for details
                            </span>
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
                                const precipProb = Math.round(d.precip_prob_max_pct ?? 0);
                                const isOpen = expandedDay === d.date;

                                return (
                                    <div key={d.date} className="py-1.5">
                                        <button
                                            type="button"
                                            onClick={() => setExpandedDay(isOpen ? null : d.date)}
                                            className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1.5 text-left transition hover:bg-[var(--bg-subtle)]/60"
                                        >
                                            <div className="w-16 shrink-0">
                                                <div className="text-[13px] font-bold text-[var(--text-primary)]">
                                                    {dayTitle.main}
                                                </div>
                                                <div className="text-[10.5px] text-[var(--text-muted)]">
                                                    {dayTitle.sub}
                                                </div>
                                            </div>

                                            <div className="flex w-14 shrink-0 items-center gap-1">
                                                <DayIcon className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" />
                                                <span className="font-mono text-[10.5px] font-bold text-sky-400">
                                                    {precipProb >= 15 ? `${precipProb}%` : ""}
                                                </span>
                                            </div>

                                            <span className="w-8 shrink-0 text-right font-mono text-xs text-[var(--text-muted)] tabular-nums">
                                                {lo}°
                                            </span>

                                            <div className="relative h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                                <div
                                                    className="absolute inset-y-0 rounded-full"
                                                    style={{
                                                        left: `${leftPct}%`,
                                                        width: `${widthPct}%`,
                                                        background:
                                                            "linear-gradient(90deg, #38bdf8 0%, #f59e0b 65%, #f97316 100%)",
                                                    }}
                                                />
                                            </div>

                                            <span className="w-8 shrink-0 font-mono text-xs font-bold text-[var(--text-primary)] tabular-nums">
                                                {hi}°
                                            </span>
                                        </button>

                                        {isOpen && (
                                            <div className="mt-1.5 grid grid-cols-2 gap-2 rounded-2xl border border-[var(--border-subtle)]/60 bg-[var(--bg-subtle)]/45 p-3 text-xs sm:grid-cols-4">
                                                <div>
                                                    <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                        Condition
                                                    </div>
                                                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                                                        {info.label}
                                                    </div>
                                                </div>
                                                <div>
                                                    <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                        Precip Total
                                                    </div>
                                                    <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                                        {typeof d.precip_sum_in === "number"
                                                            ? `${d.precip_sum_in.toFixed(2)} in`
                                                            : "0.00 in"}
                                                    </div>
                                                </div>
                                                <div>
                                                    <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                        Peak Wind
                                                    </div>
                                                    <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                                                        {typeof d.wind_speed_max_mph === "number"
                                                            ? `${toUnitWind(d.wind_speed_max_mph, unit)} ${unit === "C" ? "km/h" : "mph"}`
                                                            : "—"}
                                                    </div>
                                                </div>
                                                <div>
                                                    <div className="text-[10px] uppercase text-[var(--text-muted)]">
                                                        Sun · UV
                                                    </div>
                                                    <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                                                        {formatIsoClock(d.sunrise)} / UV{" "}
                                                        {typeof d.uv_index_max === "number"
                                                            ? d.uv_index_max.toFixed(0)
                                                            : "—"}
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </section>

                    {/* Meteorological Telemetry Bento Grid */}
                    <div className="grid grid-cols-2 gap-3.5 lg:col-span-6">
                        <WindCompassCard
                            windSpeedMph={cur?.wind_speed_mph ?? 0}
                            windGustMph={cur?.wind_gust_mph}
                            windDirDeg={cur?.wind_dir_deg}
                            unit={unit}
                        />

                        {/* Barometric Pressure */}
                        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
                            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1.5">
                                    <Gauge className="h-3.5 w-3.5 text-violet-400" />
                                    Pressure
                                </span>
                                {localStation?.pressure_trend && (
                                    <span className="inline-flex items-center gap-0.5 font-mono text-[10.5px] capitalize text-[var(--text-secondary)]">
                                        {localStation.pressure_trend === "rising" ? (
                                            <ArrowUp className="h-3 w-3 text-emerald-400" />
                                        ) : localStation.pressure_trend === "falling" ? (
                                            <ArrowDown className="h-3 w-3 text-amber-400" />
                                        ) : (
                                            <ArrowRight className="h-3 w-3 text-sky-400" />
                                        )}
                                        {localStation.pressure_trend}
                                    </span>
                                )}
                            </div>
                            <div>
                                <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                                    {typeof cur?.pressure_inhg === "number"
                                        ? cur.pressure_inhg.toFixed(2)
                                        : "—"}
                                    <span className="ml-1 text-xs font-medium text-[var(--text-muted)]">
                                        inHg
                                    </span>
                                </div>
                                <p className="mt-1 font-mono text-[11.5px] text-[var(--text-muted)]">
                                    {typeof cur?.pressure_hpa === "number"
                                        ? `${cur.pressure_hpa.toFixed(1)} hPa (MSL)`
                                        : "Mean sea-level pressure"}
                                </p>
                            </div>
                        </div>

                        {/* Air Quality Index */}
                        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
                            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1.5">
                                    <CloudSun className="h-3.5 w-3.5 text-emerald-400" />
                                    Air Quality
                                </span>
                                <span className="font-semibold" style={{ color: aqiInfo.color }}>
                                    {aqiInfo.label}
                                </span>
                            </div>
                            <div className="space-y-2">
                                <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                                    {forecast.air_quality?.us_aqi ?? "—"}
                                    <span className="ml-1 text-xs font-medium text-[var(--text-muted)]">
                                        US AQI
                                    </span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                    <div
                                        className="h-full rounded-full"
                                        style={{ width: `${aqiInfo.pct}%`, backgroundColor: aqiInfo.color }}
                                    />
                                </div>
                                <div className="flex items-center justify-between font-mono text-[10.5px] text-[var(--text-muted)]">
                                    <span>PM2.5 {forecast.air_quality?.pm2_5?.toFixed(1) ?? "—"}</span>
                                    <span>O₃ {forecast.air_quality?.ozone?.toFixed(0) ?? "—"}</span>
                                </div>
                            </div>
                        </div>

                        {/* Sun & Daylight Arc */}
                        <SolarArcWidget
                            sunrise={today?.sunrise}
                            sunset={today?.sunset}
                            daylightSeconds={today?.daylight_seconds}
                            fetchedAt={forecast.fetched_at}
                        />

                        {/* Humidity & Dew Point */}
                        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
                            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1.5">
                                    <Droplets className="h-3.5 w-3.5 text-sky-400" />
                                    Humidity
                                </span>
                                {typeof cur?.dew_point_f === "number" && (
                                    <span className="font-mono text-[var(--text-secondary)]">
                                        Dew {toUnitTemp(cur.dew_point_f, unit)}°
                                    </span>
                                )}
                            </div>
                            <div>
                                <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                                    {Math.round(cur?.humidity_pct ?? 0)}%
                                </div>
                                <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                                    {describeDewPoint(cur?.dew_point_f)}
                                </p>
                            </div>
                        </div>

                        {/* UV Index & Visibility */}
                        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
                            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1.5">
                                    <Eye className="h-3.5 w-3.5 text-amber-400" />
                                    UV &amp; Visibility
                                </span>
                                <span className="font-semibold" style={{ color: uvInfo.color }}>
                                    UV {uvInfo.label}
                                </span>
                            </div>
                            <div className="space-y-1.5">
                                <div className="flex items-baseline justify-between">
                                    <span className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                                        {typeof cur?.uv_index === "number" ? cur.uv_index.toFixed(1) : "—"}
                                    </span>
                                    <span className="font-mono text-xs text-[var(--text-secondary)]">
                                        {typeof cur?.visibility_mi === "number"
                                            ? unit === "C"
                                                ? `${(cur.visibility_mi * 1.609).toFixed(0)} km`
                                                : `${cur.visibility_mi.toFixed(0)} mi`
                                            : "—"}
                                    </span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                    <div
                                        className="h-full rounded-full"
                                        style={{ width: `${uvInfo.pct}%`, backgroundColor: uvInfo.color }}
                                    />
                                </div>
                                <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                                    <span className="inline-flex items-center gap-1">
                                        <Cloud className="h-3 w-3" />
                                        Clouds {Math.round(cur?.cloud_cover_pct ?? 0)}%
                                    </span>
                                    {typeof cur?.precip_in === "number" && (
                                        <span className="inline-flex items-center gap-1 font-mono">
                                            <CloudDrizzle className="h-3 w-3 text-sky-400" />
                                            {cur.precip_in.toFixed(2)} in
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Personal Weather Station (PWS) Local Aggregation Hub */}
            <section className="sentinel-surface-card space-y-3.5 rounded-3xl p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5">
                        <span
                            className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                                usingLocalStation
                                    ? "bg-emerald-500/18 text-emerald-400"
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
                                    <span className="rounded-full bg-emerald-500/18 px-2 py-0.5 text-[10.5px] font-bold text-emerald-400">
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

                {/* Live Local Station Telemetry Strip */}
                {localStation && (
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
                        {typeof localStation.temp_f === "number" && (
                            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/8 p-3">
                                <div className="text-[10.5px] text-[var(--text-muted)]">Backyard Temp</div>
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

                {/* Plug-and-Play Hardware Setup Guide */}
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
                                    <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>, or
                                    pair any HomeKit/Matter outdoor sensor for automatic aggregation.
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
                                        <Check className="h-3 w-3 text-emerald-400" />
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
        </div>
    );
}
