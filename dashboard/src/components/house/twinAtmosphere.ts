export type TwinSkyPhase = "night" | "dawn" | "day" | "golden" | "dusk";

export type TwinWeatherKind = "clear" | "partly_cloudy" | "overcast" | "fog" | "rain" | "snow" | "storm";

export interface TwinAtmosphereState {
    phase: TwinSkyPhase;
    weather: TwinWeatherKind;
    label: string;
    sunAltDeg: number;
    sunAzDeg: number;
    sunPosition: [number, number, number];
    sunHex: string;
    sunIntensity: number;
    hemiSkyHex: string;
    hemiGroundHex: string;
    hemiIntensity: number;
    rimHex: string;
    rimIntensity: number;
    skyHex: string;
    fogDensity: number;
    envIntensity: number;
    exposure: number;
    isNight: boolean;
}

export function classifyWmoWeather(code: number | undefined | null): TwinWeatherKind {
    if (typeof code !== "number" || !Number.isFinite(code)) return "clear";
    if (code <= 1) return "clear";
    if (code === 2) return "partly_cloudy";
    if (code === 3) return "overcast";
    if (code === 45 || code === 48) return "fog";
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
    if (code >= 95) return "storm";
    return "partly_cloudy";
}

function weatherLabel(w: TwinWeatherKind): string {
    switch (w) {
        case "clear":
            return "Clear";
        case "partly_cloudy":
            return "Partly Cloudy";
        case "overcast":
            return "Overcast";
        case "fog":
            return "Foggy";
        case "rain":
            return "Rain";
        case "snow":
            return "Snow";
        case "storm":
            return "Storm";
    }
}

/**
 * Computes approximate solar altitude & azimuth (degrees, azimuth clockwise from North)
 * using NOAA solar position equations. Falls back to 40°N local solar time if coords absent.
 */
export function computeSolarPosition(
    now: Date,
    latitude?: number | null,
    longitude?: number | null,
    locationConfigured = true,
): { altDeg: number; azDeg: number } {
    const validCoords =
        locationConfigured &&
        typeof latitude === "number" &&
        typeof longitude === "number" &&
        Number.isFinite(latitude) &&
        Number.isFinite(longitude) &&
        latitude >= -89 &&
        latitude <= 89 &&
        !(Math.abs(latitude) < 0.001 && Math.abs(longitude) < 0.001);
    const lat = validCoords ? latitude : 40.0;

    const startOfYearUtc = Date.UTC(now.getUTCFullYear(), 0, 1);
    const dayOfYear = Math.floor((now.getTime() - startOfYearUtc) / 86_400_000) + 1;
    const hourUtc = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
    const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (hourUtc - 12) / 24);

    const eqtime =
        229.18 *
        (0.000075 +
            0.001868 * Math.cos(gamma) -
            0.032077 * Math.sin(gamma) -
            0.014615 * Math.cos(2 * gamma) -
            0.040849 * Math.sin(2 * gamma));

    const decl =
        0.006918 -
        0.399912 * Math.cos(gamma) +
        0.070257 * Math.sin(gamma) -
        0.006758 * Math.cos(2 * gamma) +
        0.000907 * Math.sin(2 * gamma) -
        0.002697 * Math.cos(3 * gamma) +
        0.00148 * Math.sin(3 * gamma);

    let trueSolarMinutes: number;
    if (validCoords && typeof longitude === "number") {
        trueSolarMinutes = (hourUtc * 60 + eqtime + 4 * longitude + 1440) % 1440;
    } else {
        // Approximate from browser's local clock when location isn't configured yet
        trueSolarMinutes = now.getHours() * 60 + now.getMinutes();
    }
    const haDeg = trueSolarMinutes / 4 - 180;
    const deg2rad = Math.PI / 180;
    const latRad = lat * deg2rad;
    const haRad = haDeg * deg2rad;

    const sinAlt = Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos(haRad);
    const altRad = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
    const altDeg = altRad / deg2rad;

    const cosAz =
        (Math.sin(decl) - Math.sin(altRad) * Math.sin(latRad)) /
        Math.max(1e-5, Math.cos(altRad) * Math.cos(latRad));
    let azDeg = Math.acos(Math.max(-1, Math.min(1, cosAz))) / deg2rad;
    if (haDeg > 0) azDeg = 360 - azDeg;

    return { altDeg, azDeg };
}

/**
 * Computes real-time sky, sun/moon directional lighting, hemisphere bounce, and fog
 * for the 3D House "All" / Exterior views based on time of day & live local weather.
 */
export function computeLiveAtmosphere(params: {
    now?: Date;
    latitude?: number | null;
    longitude?: number | null;
    locationConfigured?: boolean;
    weatherCode?: number | null;
    isDayHint?: boolean | null;
}): TwinAtmosphereState {
    const now = params.now ?? new Date();
    const { altDeg, azDeg } = computeSolarPosition(
        now,
        params.latitude,
        params.longitude,
        params.locationConfigured ?? true,
    );
    const weather = classifyWmoWeather(params.weatherCode);

    // Determine sky phase from solar altitude (with subtle morning/evening distinction via azimuth)
    let phase: TwinSkyPhase;
    if (altDeg < -4) {
        phase = "night";
    } else if (altDeg < 6) {
        phase = azDeg < 180 ? "dawn" : "dusk";
    } else if (altDeg < 16) {
        phase = "golden";
    } else {
        phase = "day";
    }

    // Respect live weather is_day hint near horizon edge cases
    if (params.isDayHint === false && altDeg < 4) {
        phase = "night";
    }

    // House center in glTF Y-up meters is around (13.1, 3.0, -4.5)
    // glTF axes: +X = East, -Z = North, +Y = Up
    const dist = 54;
    let sunPosition: [number, number, number];
    if (phase === "night") {
        // Gentle moonlit angle from SSW so shadows stay legible at night
        sunPosition = [13.1 - 24, 30, -4.5 + 32];
    } else {
        const clampedAlt = Math.max(8, altDeg) * (Math.PI / 180);
        const azRad = azDeg * (Math.PI / 180);
        const horiz = dist * Math.cos(clampedAlt);
        sunPosition = [
            13.1 + horiz * Math.sin(azRad),
            Math.max(7, dist * Math.sin(clampedAlt)),
            -4.5 - horiz * Math.cos(azRad),
        ];
    }

    // Cloud/precipitation attenuation multipliers
    const weatherSunScale: Record<TwinWeatherKind, number> = {
        clear: 1.0,
        partly_cloudy: 0.78,
        overcast: 0.45,
        fog: 0.38,
        rain: 0.35,
        snow: 0.52,
        storm: 0.24,
    };
    const weatherFog: Record<TwinWeatherKind, number> = {
        clear: 0.0028,
        partly_cloudy: 0.0036,
        overcast: 0.0048,
        fog: 0.0115,
        rain: 0.0072,
        snow: 0.0085,
        storm: 0.0095,
    };

    const sunScale = weatherSunScale[weather];
    const fogDensity = weatherFog[weather];

    if (phase === "night") {
        const skyByWeather: Record<TwinWeatherKind, string> = {
            clear: "#0b1324",
            partly_cloudy: "#111a2c",
            overcast: "#161d29",
            fog: "#1b2430",
            rain: "#101722",
            snow: "#1c2638",
            storm: "#0a0f18",
        };
        return {
            phase,
            weather,
            label: `Night · ${weatherLabel(weather)}`,
            sunAltDeg: altDeg,
            sunAzDeg: azDeg,
            sunPosition,
            sunHex: "#93b8ff",
            sunIntensity: 0.38 * Math.max(0.55, sunScale),
            hemiSkyHex: "#314975",
            hemiGroundHex: "#141821",
            hemiIntensity: 0.42,
            rimHex: "#607db8",
            rimIntensity: 0.22,
            skyHex: skyByWeather[weather],
            fogDensity: fogDensity * 1.15,
            envIntensity: 0.16,
            exposure: 0.92,
            isNight: true,
        };
    }

    if (phase === "dawn" || phase === "dusk") {
        const isCloudy = weather !== "clear" && weather !== "partly_cloudy";
        return {
            phase,
            weather,
            label: `${phase === "dawn" ? "Dawn" : "Dusk"} · ${weatherLabel(weather)}`,
            sunAltDeg: altDeg,
            sunAzDeg: azDeg,
            sunPosition,
            sunHex: isCloudy ? "#d8a48f" : "#ff9b5e",
            sunIntensity: 1.05 * sunScale,
            hemiSkyHex: isCloudy ? "#525b70" : "#6c6f9c",
            hemiGroundHex: "#2a2324",
            hemiIntensity: 0.65,
            rimHex: "#7b93c9",
            rimIntensity: 0.32,
            skyHex: isCloudy ? "#2b3242" : phase === "dawn" ? "#3b3554" : "#2c2845",
            fogDensity,
            envIntensity: 0.32,
            exposure: 0.98,
            isNight: false,
        };
    }

    if (phase === "golden") {
        const isCloudy = weather !== "clear" && weather !== "partly_cloudy";
        return {
            phase,
            weather,
            label: `Golden Hour · ${weatherLabel(weather)}`,
            sunAltDeg: altDeg,
            sunAzDeg: azDeg,
            sunPosition,
            sunHex: isCloudy ? "#f3d8bc" : "#ffba78",
            sunIntensity: 1.55 * sunScale,
            hemiSkyHex: isCloudy ? "#8a99ad" : "#9db8de",
            hemiGroundHex: "#3d332a",
            hemiIntensity: 0.85,
            rimHex: "#9fb8e8",
            rimIntensity: 0.4,
            skyHex: isCloudy ? "#465161" : "#4b5d7a",
            fogDensity,
            envIntensity: 0.46,
            exposure: 1.04,
            isNight: false,
        };
    }

    // Daytime ("day")
    const daySkyByWeather: Record<TwinWeatherKind, string> = {
        clear: "#5b82b5",
        partly_cloudy: "#617ea3",
        overcast: "#5a6675",
        fog: "#7a8796",
        rain: "#445061",
        snow: "#7c8c9e",
        storm: "#313b4a",
    };
    const dayHemiSkyByWeather: Record<TwinWeatherKind, string> = {
        clear: "#cde3ff",
        partly_cloudy: "#d5e2f2",
        overcast: "#cfd8e3",
        fog: "#dde4ec",
        rain: "#aebbc9",
        snow: "#e8eff7",
        storm: "#8996a8",
    };

    return {
        phase,
        weather,
        label: `Day · ${weatherLabel(weather)}`,
        sunAltDeg: altDeg,
        sunAzDeg: azDeg,
        sunPosition,
        sunHex: weather === "clear" || weather === "partly_cloudy" ? "#fff4df" : "#dde6f0",
        sunIntensity: 1.85 * sunScale,
        hemiSkyHex: dayHemiSkyByWeather[weather],
        hemiGroundHex: weather === "snow" ? "#6c7682" : "#443d34",
        hemiIntensity: weather === "overcast" || weather === "snow" ? 1.15 : 0.95,
        rimHex: "#c4d4f5",
        rimIntensity: 0.42,
        skyHex: daySkyByWeather[weather],
        fogDensity,
        envIntensity: weather === "storm" || weather === "rain" ? 0.36 : 0.56,
        exposure: weather === "storm" ? 0.96 : 1.06,
        isNight: false,
    };
}
