import { useMemo } from "react";
import {
    ArrowDown,
    ArrowRight,
    ArrowUp,
    Car,
    Cloud,
    CloudDrizzle,
    CloudRain,
    CloudSun,
    Droplets,
    Eye,
    Footprints,
    Gauge,
    Home,
    Moon,
    Sparkles,
    Sun,
    Sunrise,
    Sunset,
    Wind,
} from "lucide-react";
import type { WeatherAirQuality, WeatherForecastResponse } from "../../api/client";
import { RollingNumber } from "../RollingNumber";
import {
    analyzeMinutelyNowcast,
    computeActivityReadiness,
    computeGoldenHour,
    computeMoonPhase,
    describeAqi,
    describeBeaufort,
    describeDewPoint,
    describePressure,
    describeUv,
    formatDurationHM,
    formatIsoClock,
    toCardinal,
    toUnitTemp,
    toUnitWind,
    type ActivityReadinessItem,
} from "./WeatherHelpers";

/**
 * Pure SVG/CSS subtle atmospheric weather backdrop for the Hero card.
 * Respects Sentinel's theme tokens and adapts smoothly to rain, snow, clear day, clear night, and storms.
 */
export function WeatherHeroAtmosphere({ weatherCode, isDay }: { weatherCode: number; isDay: boolean }) {
    const isRain = (weatherCode >= 51 && weatherCode <= 67) || (weatherCode >= 80 && weatherCode <= 82);
    const isSnow = (weatherCode >= 71 && weatherCode <= 77) || weatherCode === 85 || weatherCode === 86;
    const isStorm = weatherCode >= 95;
    const isClearNight = !isDay && weatherCode <= 2;

    const glowColor = isStorm
        ? "rgba(168, 85, 247, 0.36)"
        : isRain
          ? "rgba(56, 189, 248, 0.32)"
          : isSnow
            ? "rgba(186, 230, 253, 0.32)"
            : !isDay
              ? "rgba(99, 102, 241, 0.32)"
              : "var(--accent)";

    return (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            <div
                className="absolute -top-24 -right-20 h-80 w-80 rounded-full opacity-30 blur-3xl transition-colors duration-700"
                style={{
                    background: `radial-gradient(circle, ${glowColor} 0%, transparent 72%)`,
                }}
            />
            <div
                className="absolute -bottom-24 -left-16 h-56 w-56 rounded-full opacity-15 blur-3xl"
                style={{
                    background: "radial-gradient(circle, var(--status-info) 0%, transparent 72%)",
                }}
            />

            {isClearNight && (
                <svg
                    className="absolute inset-0 h-full w-full opacity-45"
                    viewBox="0 0 600 220"
                    preserveAspectRatio="none"
                >
                    {[
                        [82, 34, 1.3],
                        [144, 62, 1.0],
                        [235, 28, 1.6],
                        [310, 52, 1.1],
                        [392, 22, 1.4],
                        [468, 46, 1.8],
                        [525, 30, 1.2],
                        [558, 72, 1.5],
                        [422, 84, 1.0],
                        [190, 96, 1.1],
                    ].map(([cx, cy, r], i) => (
                        <circle
                            key={i}
                            cx={cx}
                            cy={cy}
                            r={r}
                            fill="currentColor"
                            className="text-sky-200"
                            opacity={0.4 + (i % 3) * 0.22}
                        />
                    ))}
                </svg>
            )}

            {isRain && (
                <svg
                    className="absolute inset-0 h-full w-full opacity-25"
                    viewBox="0 0 600 220"
                    preserveAspectRatio="none"
                >
                    {Array.from({ length: 18 }).map((_, i) => {
                        const x = 35 + i * 33;
                        const y = (i * 37) % 140;
                        return (
                            <line
                                key={i}
                                x1={x}
                                y1={y}
                                x2={x - 9}
                                y2={y + 26}
                                stroke="#38bdf8"
                                strokeWidth="1.2"
                                strokeLinecap="round"
                                opacity={0.45 + (i % 3) * 0.18}
                            />
                        );
                    })}
                </svg>
            )}

            {isSnow && (
                <svg
                    className="absolute inset-0 h-full w-full opacity-35"
                    viewBox="0 0 600 220"
                    preserveAspectRatio="none"
                >
                    {Array.from({ length: 16 }).map((_, i) => (
                        <circle
                            key={i}
                            cx={30 + i * 37}
                            cy={20 + ((i * 49) % 175)}
                            r={1.6 + (i % 3) * 0.7}
                            fill="#e0f2fe"
                            opacity={0.5 + (i % 3) * 0.16}
                        />
                    ))}
                </svg>
            )}
        </div>
    );
}

/** Apple Weather / Dark Sky style 2-Hour Hyperlocal Precipitation Nowcast. */
export function NextHourPrecipCard({
    forecast,
    unit,
}: {
    forecast: WeatherForecastResponse;
    unit: "F" | "C";
}) {
    const summary = useMemo(
        () => analyzeMinutelyNowcast(forecast.minutely_15, unit),
        [forecast.minutely_15, unit],
    );

    if (summary.buckets.length === 0) return null;

    if (!summary.hasPrecip) {
        return (
            <div className="sentinel-surface-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                        <CloudRain className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                        <div className="text-xs font-bold text-[var(--text-primary)]">{summary.headline}</div>
                        <p className="truncate text-[11px] text-[var(--text-muted)]">
                            15-min hyperlocal radar nowcast · Next 2 hours
                        </p>
                    </div>
                </div>
                <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10.5px] font-bold text-emerald-400">
                    0% precip
                </span>
            </div>
        );
    }

    return (
        <section className="sentinel-surface-card space-y-3 rounded-3xl border border-sky-400/30 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/18 text-sky-400">
                        <CloudRain className="h-4 w-4" />
                    </span>
                    <div>
                        <h2 className="text-sm font-bold text-[var(--text-primary)]">{summary.headline}</h2>
                        <p className="text-[11.5px] text-[var(--text-muted)]">{summary.subline}</p>
                    </div>
                </div>
                <span className="rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-sky-400">
                    Next 2 Hours
                </span>
            </div>

            <div className="grid grid-cols-8 items-end gap-1.5 pt-1">
                {summary.buckets.map((b, i) => {
                    const barColor =
                        b.intensity === "heavy"
                            ? "#3b82f6"
                            : b.intensity === "moderate"
                              ? "#0ea5e9"
                              : b.intensity === "light"
                                ? "#38bdf8"
                                : "var(--border-subtle)";
                    return (
                        <div key={`${b.label}-${i}`} className="flex flex-col items-center gap-1.5">
                            <div className="flex h-16 w-full items-end rounded-lg bg-[var(--bg-subtle)]/65 p-1">
                                <div
                                    className="w-full rounded-md transition-all duration-500"
                                    style={{
                                        height: b.pct > 0 ? `${b.pct}%` : "4px",
                                        backgroundColor: barColor,
                                        opacity: b.pct > 0 ? 0.92 : 0.35,
                                    }}
                                />
                            </div>
                            <span className="font-mono text-[10px] text-[var(--text-muted)]">{b.label}</span>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

function ActivityIcon({ id }: { id: string }) {
    if (id === "run") return <Footprints className="h-3.5 w-3.5" />;
    if (id === "drive") return <Car className="h-3.5 w-3.5" />;
    if (id === "windows") return <Home className="h-3.5 w-3.5" />;
    return <Sparkles className="h-3.5 w-3.5" />;
}

export function ActivityReadinessStrip({
    forecast,
    unit,
}: {
    forecast: WeatherForecastResponse;
    unit: "F" | "C";
}) {
    const items: ActivityReadinessItem[] = useMemo(
        () => computeActivityReadiness(forecast, unit),
        [forecast, unit],
    );

    return (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {items.map((item) => {
                const toneColor =
                    item.tone === "ok"
                        ? "var(--status-ok)"
                        : item.tone === "warn"
                          ? "var(--status-warn)"
                          : "var(--status-err)";
                return (
                    <div
                        key={item.id}
                        className="sentinel-surface-card flex min-w-0 flex-col justify-between gap-1.5 rounded-2xl p-3"
                    >
                        <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <span className="shrink-0" style={{ color: toneColor }}>
                                    <ActivityIcon id={item.id} />
                                </span>
                                <span className="truncate">{item.label}</span>
                            </span>
                            <span
                                className="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold"
                                style={{
                                    color: toneColor,
                                    backgroundColor: `color-mix(in srgb, ${toneColor} 15%, transparent)`,
                                }}
                            >
                                {item.status}
                            </span>
                        </div>
                        <p className="truncate text-[11.5px] text-[var(--text-secondary)]">{item.detail}</p>
                    </div>
                );
            })}
        </div>
    );
}

/** Precision Wind Rose + Beaufort Descriptor Card. */
export function WindCompassCard({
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
    const beaufort = describeBeaufort(windSpeedMph);

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <Wind className="h-3.5 w-3.5 text-sky-400" />
                    Wind
                </span>
                <span className="font-mono text-[var(--text-secondary)]">
                    {toCardinal(windDirDeg)}
                    {typeof windDirDeg === "number" ? ` · ${Math.round(windDirDeg)}°` : ""}
                </span>
            </div>

            <div className="flex items-center justify-between gap-3 py-0.5">
                <div className="min-w-0">
                    <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                        <RollingNumber value={speed} />{" "}
                        <span className="text-xs font-medium text-[var(--text-muted)]">{speedUnit}</span>
                    </div>
                    <p className="mt-0.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                        {beaufort.label}
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                        {gust !== null ? `Gusts to ${gust} ${speedUnit}` : "Steady surface wind"}
                    </p>
                </div>

                <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
                    <svg viewBox="0 0 80 80" className="h-full w-full">
                        <circle
                            cx="40"
                            cy="40"
                            r="34"
                            fill="var(--bg-subtle)"
                            fillOpacity="0.55"
                            stroke="var(--border-subtle)"
                            strokeWidth="1.5"
                        />
                        {Array.from({ length: 12 }).map((_, i) => {
                            const angle = (i * 30 * Math.PI) / 180;
                            const inner = i % 3 === 0 ? 27 : 30;
                            return (
                                <line
                                    key={i}
                                    x1={40 + Math.sin(angle) * inner}
                                    y1={40 - Math.cos(angle) * inner}
                                    x2={40 + Math.sin(angle) * 33}
                                    y2={40 - Math.cos(angle) * 33}
                                    stroke="var(--text-muted)"
                                    strokeOpacity={i % 3 === 0 ? 0.6 : 0.28}
                                    strokeWidth={i % 3 === 0 ? 1.4 : 1}
                                />
                            );
                        })}
                        <text
                            x="40"
                            y="15"
                            textAnchor="middle"
                            fontSize="7.5"
                            fontWeight="700"
                            fill="var(--text-muted)"
                        >
                            N
                        </text>
                        <text
                            x="66"
                            y="42.5"
                            textAnchor="middle"
                            fontSize="7"
                            fontWeight="700"
                            fill="var(--text-muted)"
                        >
                            E
                        </text>
                        <text
                            x="40"
                            y="71"
                            textAnchor="middle"
                            fontSize="7"
                            fontWeight="700"
                            fill="var(--text-muted)"
                        >
                            S
                        </text>
                        <text
                            x="14"
                            y="42.5"
                            textAnchor="middle"
                            fontSize="7"
                            fontWeight="700"
                            fill="var(--text-muted)"
                        >
                            W
                        </text>
                        <g transform={`rotate(${rot} 40 40)`}>
                            <line
                                x1="40"
                                y1="54"
                                x2="40"
                                y2="23"
                                stroke="#38bdf8"
                                strokeWidth="2.4"
                                strokeLinecap="round"
                            />
                            <polygon points="40,18 35.5,27 44.5,27" fill="#38bdf8" />
                            <circle
                                cx="40"
                                cy="40"
                                r="3.5"
                                fill="var(--bg-surface)"
                                stroke="#38bdf8"
                                strokeWidth="2"
                            />
                        </g>
                    </svg>
                </div>
            </div>
        </div>
    );
}

/** Precision Semi-Circular Barometric Pressure Dial Card. */
export function BarometerGaugeCard({
    pressureInhg,
    pressureHpa,
    trend,
}: {
    pressureInhg?: number | null;
    pressureHpa?: number | null;
    trend?: string | null;
}) {
    const info = describePressure(pressureInhg, trend);
    // Map pct (0..100) to angle (-135deg .. +135deg around semicircle top)
    const angleDeg = -90 + (info.pct / 100) * 180;
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    const tipX = 60 + Math.cos(rad) * 36;
    const tipY = 58 + Math.sin(rad) * 36;

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <Gauge className="h-3.5 w-3.5 text-violet-400" />
                    Barometer
                </span>
                {trend && (
                    <span className="inline-flex items-center gap-0.5 font-mono text-[10.5px] capitalize text-[var(--text-secondary)]">
                        {trend === "rising" ? (
                            <ArrowUp className="h-3 w-3 text-emerald-400" />
                        ) : trend === "falling" ? (
                            <ArrowDown className="h-3 w-3 text-amber-400" />
                        ) : (
                            <ArrowRight className="h-3 w-3 text-sky-400" />
                        )}
                        {trend}
                    </span>
                )}
            </div>

            <div className="flex items-center justify-between gap-2">
                <div>
                    <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                        {typeof pressureInhg === "number" ? pressureInhg.toFixed(2) : "—"}
                        <span className="ml-1 text-xs font-medium text-[var(--text-muted)]">inHg</span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                        {typeof pressureHpa === "number" ? `${pressureHpa.toFixed(1)} hPa MSL` : "Sea-level"}
                    </p>
                </div>

                <svg viewBox="0 0 120 68" className="h-12 w-[88px] shrink-0 overflow-visible">
                    <path
                        d="M 14 58 A 46 46 0 0 1 106 58"
                        fill="none"
                        stroke="var(--border-subtle)"
                        strokeWidth="6"
                        strokeLinecap="round"
                    />
                    <path
                        d="M 14 58 A 46 46 0 0 1 106 58"
                        fill="none"
                        stroke="url(#sentinelBaroGrad)"
                        strokeWidth="6"
                        strokeLinecap="round"
                        strokeOpacity="0.85"
                    />
                    <defs>
                        <linearGradient id="sentinelBaroGrad" x1="0" y1="0" x2="1" y2="0">
                            <stop offset="0%" stopColor="#f59e0b" />
                            <stop offset="50%" stopColor="#8b5cf6" />
                            <stop offset="100%" stopColor="#10b981" />
                        </linearGradient>
                    </defs>
                    <line
                        x1="60"
                        y1="58"
                        x2={tipX}
                        y2={tipY}
                        stroke="var(--text-primary)"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                    />
                    <circle cx="60" cy="58" r="3.8" fill="var(--accent)" />
                    <text x="12" y="67" fontSize="7.5" fill="var(--text-muted)">
                        Low
                    </text>
                    <text x="91" y="67" fontSize="7.5" fill="var(--text-muted)">
                        High
                    </text>
                </svg>
            </div>

            <p className="text-[11px] text-[var(--text-muted)]">{info.summary}</p>
        </div>
    );
}

/** Air Quality Spectrum Gauge + 24h Trend Sparkline + Pollutant Breakdown. */
export function AirQualityCard({ airQuality }: { airQuality?: WeatherAirQuality | null }) {
    const aqiInfo = describeAqi(airQuality?.us_aqi);
    const hourlyBars = (airQuality?.hourly_aqi ?? []).slice(0, 12);

    return (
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
                <div className="flex items-end justify-between gap-2">
                    <div>
                        <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                            {airQuality?.us_aqi ?? "—"}
                            <span className="ml-1 text-xs font-medium text-[var(--text-muted)]">US AQI</span>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)]">{aqiInfo.detail}</p>
                    </div>

                    {hourlyBars.length >= 4 && (
                        <div className="flex h-8 items-end gap-0.5" title="Next 12-hour AQI trajectory">
                            {hourlyBars.map((pt, idx) => {
                                const v = pt.us_aqi ?? 20;
                                const hPct = Math.max(18, Math.min(100, (v / 150) * 100));
                                const c = describeAqi(v).color;
                                return (
                                    <span
                                        key={`${pt.time}-${idx}`}
                                        className="w-1.5 rounded-full"
                                        style={{
                                            height: `${hPct}%`,
                                            backgroundColor: c,
                                            opacity: idx === 0 ? 1 : 0.55,
                                        }}
                                    />
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* Multi-stop EPA Spectrum Track with Indicator Pin */}
                <div className="relative h-2 w-full rounded-full bg-gradient-to-r from-emerald-500 via-amber-400 via-orange-500 to-purple-500">
                    {typeof airQuality?.us_aqi === "number" && (
                        <span
                            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md"
                            style={{
                                left: `${aqiInfo.pct}%`,
                                backgroundColor: aqiInfo.color,
                            }}
                        />
                    )}
                </div>

                <div className="grid grid-cols-3 gap-1 pt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                    <span>PM2.5 {airQuality?.pm2_5?.toFixed(1) ?? "—"}</span>
                    <span className="text-center">PM10 {airQuality?.pm10?.toFixed(0) ?? "—"}</span>
                    <span className="text-right">O₃ {airQuality?.ozone?.toFixed(0) ?? "—"}</span>
                </div>
            </div>
        </div>
    );
}

/** Accurate SVG Moon Phase Disk. */
function MoonPhaseSvg({ phase }: { phase: number }) {
    // phase: 0 = new, 0.25 = first quarter (right lit), 0.5 = full, 0.75 = last quarter (left lit)
    const isWaxing = phase <= 0.5;
    const rx = Math.abs(Math.cos(phase * 2 * Math.PI)) * 16;
    const sweepLight = phase < 0.25 || phase > 0.75 ? 0 : 1;
    const litPath = isWaxing
        ? `M 20 4 A 16 16 0 0 1 20 36 A ${rx} 16 0 0 ${sweepLight} 20 4 Z`
        : `M 20 4 A 16 16 0 0 0 20 36 A ${rx} 16 0 0 ${1 - sweepLight} 20 4 Z`;

    return (
        <svg viewBox="0 0 40 40" className="h-10 w-10 shrink-0">
            <circle cx="20" cy="20" r="16" fill="#0f172a" stroke="var(--border-strong)" strokeWidth="1" />
            {phase > 0.02 && phase < 0.98 && <path d={litPath} fill="#fef3c7" />}
            {phase >= 0.48 && phase <= 0.52 && <circle cx="20" cy="20" r="16" fill="#fef3c7" />}
            <circle cx="15" cy="14" r="2.2" fill="#94a3b8" fillOpacity="0.18" />
            <circle cx="24" cy="23" r="3" fill="#94a3b8" fillOpacity="0.14" />
        </svg>
    );
}

/** Dual Sun Arc + Lunar Astronomy Card. */
export function SolarMoonCard({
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

    const moon = useMemo(() => computeMoonPhase(new Date(fetchedAt)), [fetchedAt]);

    const t = progress;
    const oneMinus = 1 - t;
    const sunX = oneMinus * oneMinus * 12 + 2 * oneMinus * t * 100 + t * t * 188;
    const sunY = oneMinus * oneMinus * 52 + 2 * oneMinus * t * -6 + t * t * 52;
    const goldenHour = computeGoldenHour(sunset);

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <Sun className="h-3.5 w-3.5 text-amber-400" />
                    Sun &amp; Moon
                </span>
                <span className="font-mono text-[var(--text-secondary)]">
                    {formatDurationHM(daylightSeconds)}
                </span>
            </div>

            <svg viewBox="0 0 200 62" className="h-14 w-full overflow-visible">
                <line
                    x1="8"
                    y1="52"
                    x2="192"
                    y2="52"
                    stroke="currentColor"
                    strokeOpacity="0.18"
                    strokeDasharray="3 4"
                    strokeWidth="1"
                />
                <path
                    d="M 12 52 Q 100 -6 188 52"
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity="0.18"
                    strokeWidth="2.5"
                />
                <path
                    d="M 12 52 Q 100 -6 188 52"
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="2.5"
                    strokeDasharray="220"
                    strokeDashoffset={220 * (1 - progress)}
                    strokeLinecap="round"
                />
                <circle cx={sunX} cy={sunY} r="7" fill="rgba(251, 191, 36, 0.28)" />
                <circle cx={sunX} cy={sunY} r="4" fill="#fbbf24" stroke="#ffffff" strokeWidth="1.5" />
            </svg>

            <div className="flex items-center justify-between text-[11.5px]">
                <div className="flex items-center gap-1 text-[var(--text-secondary)]">
                    <Sunrise className="h-3.5 w-3.5 text-amber-400" />
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {formatIsoClock(sunrise)}
                    </span>
                </div>
                <span className="text-[10px] text-[var(--text-muted)]">Golden {goldenHour}</span>
                <div className="flex items-center gap-1 text-[var(--text-secondary)]">
                    <Sunset className="h-3.5 w-3.5 text-orange-400" />
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                        {formatIsoClock(sunset)}
                    </span>
                </div>
            </div>

            <div className="mt-0.5 flex items-center justify-between gap-2.5 border-t border-[var(--border-subtle)]/60 pt-2">
                <div className="flex min-w-0 items-center gap-2">
                    <MoonPhaseSvg phase={moon.phase} />
                    <div className="min-w-0">
                        <div className="flex items-center gap-1 text-xs font-semibold text-[var(--text-primary)]">
                            <Moon className="h-3 w-3 shrink-0 text-amber-200" />
                            <span className="truncate">{moon.name}</span>
                        </div>
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                            {moon.illuminationPct}% lit · Full in {moon.daysToFull}d
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

/** Humidity & Dew Point Comfort Gauge Card. */
export function HumidityComfortCard({
    humidityPct,
    dewPointF,
    unit,
}: {
    humidityPct: number;
    dewPointF?: number | null;
    unit: "F" | "C";
}) {
    const dpInfo = describeDewPoint(dewPointF);

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <Droplets className="h-3.5 w-3.5 text-sky-400" />
                    Humidity
                </span>
                <span className="font-semibold" style={{ color: dpInfo.color }}>
                    {dpInfo.label}
                </span>
            </div>

            <div className="space-y-2">
                <div className="flex items-baseline justify-between">
                    <span className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                        {Math.round(humidityPct)}%
                    </span>
                    {typeof dewPointF === "number" && (
                        <span className="font-mono text-xs text-[var(--text-secondary)]">
                            Dew {toUnitTemp(dewPointF, unit)}°
                        </span>
                    )}
                </div>

                <div className="relative h-2 w-full rounded-full bg-gradient-to-r from-sky-400 via-emerald-400 via-amber-400 to-rose-500">
                    {typeof dewPointF === "number" && (
                        <span
                            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md"
                            style={{ left: `${dpInfo.pct}%`, backgroundColor: dpInfo.color }}
                        />
                    )}
                </div>

                <p className="text-[11px] text-[var(--text-muted)]">{dpInfo.detail}</p>
            </div>
        </div>
    );
}

/** UV Index Spectrum + Visibility + Cloud Ceiling Card. */
export function UvVisibilityCard({
    uvIndex,
    peakUv,
    peakUvClock,
    visibilityMi,
    cloudCoverPct,
    precipIn,
    unit,
}: {
    uvIndex?: number | null;
    peakUv?: number | null;
    peakUvClock?: string | null;
    visibilityMi?: number | null;
    cloudCoverPct?: number | null;
    precipIn?: number | null;
    unit: "F" | "C";
}) {
    const uvInfo = describeUv(uvIndex);

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-2 rounded-2xl p-4">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <Eye className="h-3.5 w-3.5 text-amber-400" />
                    UV &amp; Visibility
                </span>
                <span className="font-semibold" style={{ color: uvInfo.color }}>
                    {uvInfo.label}
                </span>
            </div>

            <div className="space-y-2">
                <div className="flex items-baseline justify-between">
                    <span className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                        {typeof uvIndex === "number" ? uvIndex.toFixed(1) : "—"}
                        <span className="ml-1 text-xs font-medium text-[var(--text-muted)]">UV</span>
                    </span>
                    <span className="font-mono text-xs text-[var(--text-secondary)]">
                        {typeof visibilityMi === "number"
                            ? unit === "C"
                                ? `${(visibilityMi * 1.609).toFixed(0)} km vis`
                                : `${visibilityMi.toFixed(0)} mi vis`
                            : "—"}
                    </span>
                </div>

                <div className="relative h-2 w-full rounded-full bg-gradient-to-r from-emerald-500 via-amber-400 via-orange-500 to-purple-500">
                    {typeof uvIndex === "number" && (
                        <span
                            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md"
                            style={{ left: `${uvInfo.pct}%`, backgroundColor: uvInfo.color }}
                        />
                    )}
                </div>

                <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1">
                        <Cloud className="h-3 w-3" />
                        {Math.round(cloudCoverPct ?? 0)}% clouds
                    </span>
                    {typeof peakUv === "number" && peakUv >= 1 ? (
                        <span className="font-mono">
                            Peak {peakUv.toFixed(0)}
                            {peakUvClock ? ` @ ${peakUvClock}` : ""}
                        </span>
                    ) : typeof precipIn === "number" ? (
                        <span className="inline-flex items-center gap-1 font-mono">
                            <CloudDrizzle className="h-3 w-3 text-sky-400" />
                            {precipIn.toFixed(2)} in
                        </span>
                    ) : (
                        <span>{uvInfo.advice}</span>
                    )}
                </div>
            </div>
        </div>
    );
}
