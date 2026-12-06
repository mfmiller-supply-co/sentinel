import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Droplets, LocateFixed, MapPin, Search, Wind } from "lucide-react";
import { api } from "../api/client";
import {
    describeWmoCode,
    searchWeatherLocations,
    useLocalWeather,
    type GeocodingMatch,
} from "../hooks/useLocalWeather";
import { useUiStore, type WeatherLocationPref } from "../store/uiStore";
import { LiveWeatherRadar } from "./LiveWeatherRadar";
import { SegmentedControl } from "./ui";

function formatShortDay(isoDate: string, idx: number): string {
    if (idx === 0) return "Today";
    const parsed = new Date(`${isoDate}T12:00:00`);
    return parsed.toLocaleDateString([], { weekday: "short" });
}

export function WeatherPillPopover({
    onClose,
    rightRailDesktop = false,
}: {
    onClose: () => void;
    rightRailDesktop?: boolean;
}) {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { location, configured, data, isLoading } = useLocalWeather();
    const setWeatherLocationStore = useUiStore((s) => s.setWeatherLocation);
    const setWeatherLocation = (next: WeatherLocationPref) => {
        setWeatherLocationStore(next);
        queryClient.setQueryData(["preference", "home_location"], next);
        void api.putPreference("home_location", next).catch(() => {});
    };
    const [editingLoc, setEditingLoc] = useState(!configured);
    const [query, setQuery] = useState("");
    const [matches, setMatches] = useState<GeocodingMatch[]>([]);
    const [searching, setSearching] = useState(false);
    const [geoError, setGeoError] = useState<string | null>(null);

    const handleSearch = async () => {
        if (query.trim().length < 2) return;
        setSearching(true);
        setGeoError(null);
        try {
            const res = await searchWeatherLocations(query);
            setMatches(res);
            if (res.length === 0) {
                setGeoError("No matching locations found.");
            }
        } catch {
            setGeoError("Location lookup failed.");
        } finally {
            setSearching(false);
        }
    };

    const handleUseBrowserGeo = () => {
        if (typeof navigator === "undefined" || !navigator.geolocation) {
            setGeoError("Browser geolocation unavailable.");
            return;
        }
        setGeoError(null);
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
            () => {
                setGeoError("Location permission denied — search by city name instead.");
            },
            { timeout: 8_000 },
        );
    };

    const cond = describeWmoCode(data?.current.weatherCode ?? 0);
    const CondIcon = cond.Icon;
    const today = data?.daily[0];
    const windUnit = location.unit === "C" ? "km/h" : "mph";

    return (
        <>
            <div className="fixed inset-0 z-[84]" onClick={onClose} aria-hidden="true" />
            <div
                className={`sentinel-modal-in sentinel-elevated-panel fixed top-[calc(max(1rem,env(safe-area-inset-top))+3.5rem)] right-4 z-[86] max-h-[calc(100dvh-5.5rem)] w-[min(352px,calc(100vw-24px))] overflow-y-auto rounded-2xl p-4 ${
                    rightRailDesktop ? "md:top-4 md:right-[4.5rem]" : "md:right-8"
                }`}
            >
                <div className="flex items-center justify-between gap-2">
                    <button
                        type="button"
                        onClick={() => setEditingLoc((v) => !v)}
                        className="inline-flex min-h-[32px] min-w-0 flex-1 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="truncate">{location.label}</span>
                        <span className="shrink-0 text-[11px] text-[var(--text-muted)]">· Edit</span>
                    </button>

                    <SegmentedControl
                        ariaLabel="Temperature unit"
                        value={location.unit}
                        onChange={(u) => setWeatherLocation({ ...location, unit: u })}
                        tone="accent"
                        size="xs"
                        pill
                        className="w-[76px] shrink-0"
                        options={[
                            { value: "F", label: "°F" },
                            { value: "C", label: "°C" },
                        ]}
                    />
                </div>

                {editingLoc && (
                    <div className="mt-3 space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-2.5">
                        <div className="flex items-center gap-1.5">
                            <input
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        void handleSearch();
                                    }
                                }}
                                placeholder="City or town (e.g. Austin)…"
                                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                            />
                            <button
                                type="button"
                                disabled={searching}
                                onClick={() => void handleSearch()}
                                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)]"
                            >
                                <Search className="h-4 w-4" />
                            </button>
                        </div>
                        <button
                            type="button"
                            onClick={handleUseBrowserGeo}
                            className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-[var(--accent)] hover:underline"
                        >
                            <LocateFixed className="h-3.5 w-3.5" />
                            Use my current location
                        </button>
                        {geoError && <p className="text-[11.5px] text-[var(--status-warn)]">{geoError}</p>}
                        {matches.length > 0 && (
                            <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                                {matches.map((m) => (
                                    <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => {
                                            setWeatherLocation({
                                                label: m.admin1 ? `${m.name}, ${m.admin1}` : m.name,
                                                latitude: Number(m.latitude.toFixed(4)),
                                                longitude: Number(m.longitude.toFixed(4)),
                                                unit: location.unit,
                                            });
                                            setMatches([]);
                                            setQuery("");
                                            setEditingLoc(false);
                                        }}
                                        className="flex w-full cursor-pointer items-center justify-between px-2.5 py-2 text-left text-[12.5px] hover:bg-[var(--bg-hover)]"
                                    >
                                        <span className="truncate font-medium text-[var(--text-primary)]">
                                            {m.name}
                                            {m.admin1 ? `, ${m.admin1}` : ""}
                                        </span>
                                        <span className="ml-2 shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                                            {m.country_code}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {!configured ? (
                    <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-3 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                        Search for your city above or use your browser location to enable local weather
                        forecasts and sunrise/sunset automations.
                    </div>
                ) : isLoading || !data ? (
                    <div className="mt-4 space-y-2">
                        <div className="sentinel-shimmer h-12 w-36 rounded-xl" />
                        <div className="sentinel-shimmer h-14 w-full rounded-xl" />
                    </div>
                ) : (
                    <>
                        <div className="mt-3.5 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <CondIcon className="h-6 w-6" />
                                </span>
                                <div>
                                    <div className="font-mono text-3xl font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                                        {data.current.temperature}°{location.unit}
                                    </div>
                                    <div className="mt-1 text-[12.5px] text-[var(--text-muted)]">
                                        {cond.label} · Feels {data.current.apparentTemperature}°
                                    </div>
                                </div>
                            </div>
                            {today && (
                                <div className="text-right font-mono text-[12px] text-[var(--text-secondary)]">
                                    <div>H {today.max}°</div>
                                    <div className="text-[var(--text-muted)]">L {today.min}°</div>
                                </div>
                            )}
                        </div>

                        <div className="mt-3 flex items-center gap-4 border-y border-[var(--border-subtle)]/70 py-2 text-[12px] text-[var(--text-secondary)]">
                            <span className="inline-flex items-center gap-1.5">
                                <Droplets className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {data.current.humidity}% humidity
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                                <Wind className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {data.current.windSpeed} {windUnit}
                            </span>
                        </div>

                        {data.daily.length > 0 && (
                            <div className="mt-3 grid grid-cols-4 gap-1.5">
                                {data.daily.slice(0, 4).map((d, idx) => {
                                    const DayIcon = describeWmoCode(d.weatherCode).Icon;
                                    return (
                                        <div
                                            key={d.date}
                                            className="flex flex-col items-center rounded-xl bg-[var(--bg-subtle)]/65 py-2 text-center"
                                        >
                                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                                {formatShortDay(d.date, idx)}
                                            </span>
                                            <DayIcon className="my-1.5 h-4 w-4 text-[var(--accent)]" />
                                            <span className="font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)]">
                                                {d.max}°
                                            </span>
                                            <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                {d.min}°
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        <div className="mt-3 space-y-2">
                            <div className="flex items-center justify-between px-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <span>Live Doppler Radar</span>
                                <span>NOAA NEXRAD</span>
                            </div>
                            <LiveWeatherRadar variant="popover" />
                            <div className="grid grid-cols-2 gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        void navigate({ to: "/weather" });
                                    }}
                                    className="flex cursor-pointer items-center justify-center gap-1 rounded-xl bg-[var(--accent)] px-2.5 py-2 text-xs font-bold text-[var(--accent-fg)] shadow-sm transition hover:opacity-95 active:scale-[0.98]"
                                >
                                    <span>Weather App</span>
                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        void navigate({ to: "/radar" });
                                    }}
                                    className="flex cursor-pointer items-center justify-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-bold text-[var(--text-primary)] shadow-sm transition hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-[0.98]"
                                >
                                    <span>Full Radar</span>
                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </div>
                    </>
                )}
            </div>
        </>
    );
}
