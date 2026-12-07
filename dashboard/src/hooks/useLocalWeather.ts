import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Cloud, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun, type LucideIcon } from "lucide-react";
import { api } from "../api/client";
import { useUiStore, type WeatherLocationPref } from "../store/uiStore";

export interface WeatherForecastData {
    current: {
        temperature: number;
        apparentTemperature: number;
        humidity: number;
        windSpeed: number;
        weatherCode: number;
        isDay?: boolean;
        /** Active total precipitation (mm/hr) */
        precipitationMm?: number;
        /** Active rain rate (mm/hr) */
        rainMm?: number;
        /** Active snowfall rate (cm/hr) */
        snowfallCm?: number;
        /** Real ground snow depth (meters) */
        snowDepthM?: number;
    };
    daily: Array<{
        date: string;
        max: number;
        min: number;
        weatherCode: number;
    }>;
}

export interface GeocodingMatch {
    id: number;
    name: string;
    admin1?: string;
    country_code?: string;
    latitude: number;
    longitude: number;
}

export function describeWmoCode(code: number): { label: string; Icon: LucideIcon } {
    if (code === 0) return { label: "Clear", Icon: Sun };
    if (code <= 3) return { label: "Partly Cloudy", Icon: CloudSun };
    if (code <= 48) return { label: "Foggy", Icon: Cloud };
    if (code <= 67) return { label: "Rain", Icon: CloudRain };
    if (code <= 77) return { label: "Snow", Icon: CloudSnow };
    if (code <= 82) return { label: "Showers", Icon: CloudRain };
    return { label: "Storms", Icon: CloudLightning };
}

export async function searchWeatherLocations(query: string): Promise<GeocodingMatch[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=5&language=en&format=json`;
    const resp = await fetch(url);
    if (!resp.ok) return [];
    const data = (await resp.json()) as { results?: GeocodingMatch[] };
    return data.results ?? [];
}

function parseValidLocation(val: unknown): WeatherLocationPref | null {
    if (!val || typeof val !== "object") return null;
    const obj = val as Record<string, unknown>;
    if (
        typeof obj.latitude === "number" &&
        typeof obj.longitude === "number" &&
        Number.isFinite(obj.latitude) &&
        Number.isFinite(obj.longitude) &&
        obj.latitude >= -90 &&
        obj.latitude <= 90 &&
        obj.longitude >= -180 &&
        obj.longitude <= 180
    ) {
        return {
            label: typeof obj.label === "string" && obj.label.trim() ? obj.label : "Home",
            latitude: obj.latitude,
            longitude: obj.longitude,
            unit: obj.unit === "C" ? "C" : "F",
        };
    }
    return null;
}

const UNCONFIGURED_LOCATION: WeatherLocationPref = {
    label: "Set location",
    latitude: 0,
    longitude: 0,
    unit: "F",
};

function convertWeatherForecast(
    raw: WeatherForecastData | undefined,
    unit: "F" | "C",
): WeatherForecastData | undefined {
    if (!raw) return undefined;
    const toUnit = (f: number) => (unit === "C" ? Math.round(((f - 32) * 5) / 9) : Math.round(f));
    const toWind = (mph: number) => (unit === "C" ? Math.round(mph * 1.60934) : Math.round(mph));
    return {
        current: {
            ...raw.current,
            temperature: toUnit(raw.current.temperature),
            apparentTemperature: toUnit(raw.current.apparentTemperature),
            windSpeed: toWind(raw.current.windSpeed),
        },
        daily: raw.daily.map((d) => ({
            ...d,
            max: toUnit(d.max),
            min: toUnit(d.min),
        })),
    };
}

/**
 * Shared TanStack Query weather hook (15 min cache) used by the Floating Command
 * Pill, Workspace Dashboard Weather card, Climate page, and Solar schedules.
 * Hydrates from the server-stored `home_location` preference so every device in
 * the household shares one configured city with zero hardcoded defaults.
 */
export function useLocalWeather(override?: Partial<WeatherLocationPref>) {
    const stored = useUiStore((s) => s.weatherLocation);
    const { data: remotePref } = useQuery({
        queryKey: ["preference", "home_location"],
        queryFn: () => api.getPreference("home_location"),
        staleTime: 10 * 60_000,
        retry: false,
    });

    const remoteLoc = parseValidLocation(remotePref);
    const baseLoc = remoteLoc ?? stored;
    const hasOverrideCoords =
        typeof override?.latitude === "number" && typeof override?.longitude === "number";
    const configured = hasOverrideCoords || baseLoc !== null;

    const loc: WeatherLocationPref = configured
        ? {
              label: override?.label ?? baseLoc?.label ?? "Home",
              latitude: override?.latitude ?? baseLoc?.latitude ?? 0,
              longitude: override?.longitude ?? baseLoc?.longitude ?? 0,
              unit: override?.unit ?? baseLoc?.unit ?? "F",
          }
        : UNCONFIGURED_LOCATION;

    // Always fetch in canonical Fahrenheit + mph keyed ONLY by coordinates so
    // toggling °F ↔ °C converts instantaneously in memory with zero refetch or flicker.
    const query = useQuery<WeatherForecastData>({
        queryKey: ["sentinel-weather", loc.latitude, loc.longitude],
        enabled: configured,
        queryFn: async () => {
            const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day,precipitation,rain,snowfall,snow_depth&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=4&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`;
            const resp = await fetch(url);
            if (!resp.ok) throw new Error("Weather service unavailable");
            const raw = (await resp.json()) as {
                current?: {
                    temperature_2m?: number;
                    apparent_temperature?: number;
                    relative_humidity_2m?: number;
                    wind_speed_10m?: number;
                    weather_code?: number;
                    is_day?: number;
                    precipitation?: number;
                    rain?: number;
                    snowfall?: number;
                    snow_depth?: number;
                };
                daily?: {
                    time?: string[];
                    weather_code?: number[];
                    temperature_2m_max?: number[];
                    temperature_2m_min?: number[];
                };
            };
            if (!raw.current) throw new Error("Weather payload incomplete");
            const times = raw.daily?.time ?? [];
            const codes = raw.daily?.weather_code ?? [];
            const maxes = raw.daily?.temperature_2m_max ?? [];
            const mins = raw.daily?.temperature_2m_min ?? [];
            return {
                current: {
                    temperature: raw.current.temperature_2m ?? 0,
                    apparentTemperature: raw.current.apparent_temperature ?? raw.current.temperature_2m ?? 0,
                    humidity: Math.round(raw.current.relative_humidity_2m ?? 0),
                    windSpeed: raw.current.wind_speed_10m ?? 0,
                    weatherCode: raw.current.weather_code ?? 0,
                    isDay:
                        typeof raw.current.is_day === "number"
                            ? raw.current.is_day === 1
                            : new Date().getHours() >= 6 && new Date().getHours() < 19,
                    precipitationMm:
                        typeof raw.current.precipitation === "number" ? raw.current.precipitation : 0,
                    rainMm: typeof raw.current.rain === "number" ? raw.current.rain : 0,
                    snowfallCm: typeof raw.current.snowfall === "number" ? raw.current.snowfall : 0,
                    snowDepthM: typeof raw.current.snow_depth === "number" ? raw.current.snow_depth : 0,
                },
                daily: times.map((date, idx) => ({
                    date,
                    max: maxes[idx] ?? 0,
                    min: mins[idx] ?? 0,
                    weatherCode: codes[idx] ?? 0,
                })),
            };
        },
        staleTime: 15 * 60_000,
        retry: 1,
    });

    const rawWeather = query.data;
    const convertedData = useMemo(() => convertWeatherForecast(rawWeather, loc.unit), [loc.unit, rawWeather]);

    return { location: loc, configured, ...query, data: convertedData };
}
