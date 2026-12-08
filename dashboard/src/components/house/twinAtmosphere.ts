export type TwinSkyPhase = "night" | "dawn" | "day" | "golden" | "dusk";

export type TwinWeatherKind = "clear" | "partly_cloudy" | "overcast" | "fog" | "rain" | "snow" | "storm";

export interface TwinLunarState {
    altDeg: number;
    azDeg: number;
    /** 0 = New Moon, 0.25 = First Quarter, 0.5 = Full Moon, 0.75 = Last Quarter */
    phase: number;
    /** 0..1 fraction of lunar disc illuminated */
    illumination: number;
    phaseName: string;
}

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
    /** Accurate lunar ephemeris (altitude, azimuth, phase 0..1, illumination, label) */
    moon: TwinLunarState;
    /** Observer latitude in degrees (used to orient the celestial starfield accurately) */
    latitudeDeg: number;
    /** Local Sidereal Time in degrees (0..360, rotates the star sphere accurately) */
    lstDeg: number;
    /** 0..1 cloud deck density derived from live weather */
    cloudCover: number;
    /** 0..1 visibility of stars/Milky Way (fades in smoothly through twilight, dimmed by clouds) */
    starVisibility: number;
    /** 0..1 accurate ground/roof snow accumulation (from real snow_depth or active snowfall) */
    snowAccumulation: number;
    /** 0..1 rain wetness & puddle sheen (0 when freezing/snow-covered) */
    wetness: number;
    /** 0..1 active precipitation intensity for rain streaks / falling snowflakes */
    precipIntensity: number;
    /** Wind speed in mph for subtle rain/snow drift angle */
    windSpeedMph: number;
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

function normalizeDeg(deg: number): number {
    return ((deg % 360) + 360) % 360;
}

function resolveObserverCoords(
    latitude?: number | null,
    longitude?: number | null,
    locationConfigured = true,
): { lat: number; lon: number; validCoords: boolean } {
    const validCoords =
        locationConfigured &&
        typeof latitude === "number" &&
        typeof longitude === "number" &&
        Number.isFinite(latitude) &&
        Number.isFinite(longitude) &&
        latitude >= -89 &&
        latitude <= 89 &&
        !(Math.abs(latitude) < 0.001 && Math.abs(longitude) < 0.001);
    if (validCoords) {
        return { lat: latitude, lon: longitude, validCoords: true };
    }
    // Fallback to mid-northern latitude & timezone longitude estimate when user hasn't configured location
    const tzOffsetLon = typeof Date !== "undefined" ? -(new Date().getTimezoneOffset() / 60) * 15 : -75;
    return { lat: 40.0, lon: tzOffsetLon, validCoords: false };
}

export function lunarPhaseName(phase: number): string {
    const p = ((phase % 1) + 1) % 1;
    if (p < 0.03 || p >= 0.97) return "New Moon";
    if (p < 0.22) return "Waxing Crescent";
    if (p < 0.28) return "First Quarter";
    if (p < 0.47) return "Waxing Gibbous";
    if (p < 0.53) return "Full Moon";
    if (p < 0.72) return "Waning Gibbous";
    if (p < 0.78) return "Last Quarter";
    return "Waning Crescent";
}

/**
 * Computes geocentric lunar altitude, azimuth (clockwise from North), lunar phase (0..1),
 * illumination fraction (0..1), and Local Sidereal Time (deg) using Meeus/USNO equations.
 */
export function computeLunarState(
    now: Date,
    latitude?: number | null,
    longitude?: number | null,
    locationConfigured = true,
): { moon: TwinLunarState; latitudeDeg: number; lstDeg: number } {
    const { lat, lon } = resolveObserverCoords(latitude, longitude, locationConfigured);
    const deg2rad = Math.PI / 180;
    // Days since J2000.0 (2000 Jan 1 12:00:00 UTC)
    const d = (now.getTime() - 946_728_000_000) / 86_400_000;

    // Solar ecliptic longitude (deg)
    const sunG = normalizeDeg(357.529 + 0.98560028 * d) * deg2rad;
    const sunQ = 280.459 + 0.98564736 * d;
    const sunLonDeg = normalizeDeg(sunQ + 1.915 * Math.sin(sunG) + 0.02 * Math.sin(2 * sunG));

    // Lunar ecliptic coordinates (deg/rad)
    const L = normalizeDeg(218.316 + 13.176396 * d);
    const M = normalizeDeg(134.963 + 13.064993 * d) * deg2rad;
    const F = normalizeDeg(93.272 + 13.22935 * d) * deg2rad;

    const moonLonDeg = normalizeDeg(L + 6.289 * Math.sin(M));
    const moonLatRad = 5.128 * Math.sin(F) * deg2rad;
    const moonLonRad = moonLonDeg * deg2rad;
    const eps = 23.4397 * deg2rad;

    const raRad = Math.atan2(
        Math.sin(moonLonRad) * Math.cos(eps) - Math.tan(moonLatRad) * Math.sin(eps),
        Math.cos(moonLonRad),
    );
    const decRad = Math.asin(
        Math.max(
            -1,
            Math.min(
                1,
                Math.sin(moonLatRad) * Math.cos(eps) +
                    Math.cos(moonLatRad) * Math.sin(eps) * Math.sin(moonLonRad),
            ),
        ),
    );
    const raDeg = normalizeDeg(raRad / deg2rad);

    // Greenwich Mean Sidereal Time & Local Sidereal Time (deg)
    const gmstDeg = normalizeDeg(280.16 + 360.9856235 * d);
    const lstDeg = normalizeDeg(gmstDeg + lon);

    const haRad = normalizeDeg(lstDeg - raDeg) * deg2rad;
    const latRad = lat * deg2rad;

    const sinAlt =
        Math.sin(latRad) * Math.sin(decRad) + Math.cos(latRad) * Math.cos(decRad) * Math.cos(haRad);
    const altDeg = Math.asin(Math.max(-1, Math.min(1, sinAlt))) / deg2rad;
    const azRad = Math.atan2(
        -Math.sin(haRad),
        Math.tan(decRad) * Math.cos(latRad) - Math.sin(latRad) * Math.cos(haRad),
    );
    const azDeg = normalizeDeg(azRad / deg2rad);

    const elongDeg = normalizeDeg(moonLonDeg - sunLonDeg);
    const phase = elongDeg / 360;
    const illumination = (1 - Math.cos(elongDeg * deg2rad)) / 2;

    return {
        moon: {
            altDeg,
            azDeg,
            phase,
            illumination,
            phaseName: lunarPhaseName(phase),
        },
        latitudeDeg: lat,
        lstDeg,
    };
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
    weatherOverride?: TwinWeatherKind | null;
    isDayHint?: boolean | null;
    snowDepthM?: number | null;
    snowfallCm?: number | null;
    rainMm?: number | null;
    windSpeedMph?: number | null;
}): TwinAtmosphereState {
    const now = params.now ?? new Date();
    const { altDeg, azDeg } = computeSolarPosition(
        now,
        params.latitude,
        params.longitude,
        params.locationConfigured ?? true,
    );
    const { moon, latitudeDeg, lstDeg } = computeLunarState(
        now,
        params.latitude,
        params.longitude,
        params.locationConfigured ?? true,
    );
    const weather = params.weatherOverride ?? classifyWmoWeather(params.weatherCode);

    // Compute accurate surface snow buildup (0..1), rain wetness/puddles (0..1), and active precip rate (0..1)
    const rawSnowDepthM = Math.max(0, params.snowDepthM ?? 0);
    const rawSnowfallCm = Math.max(0, params.snowfallCm ?? 0);
    const rawRainMm = Math.max(0, params.rainMm ?? 0);
    const windSpeedMph = Math.max(0, Math.min(60, params.windSpeedMph ?? 6));

    let snowAccumulation = 0;
    if (params.weatherOverride === "snow") {
        snowAccumulation = 0.78;
    } else if (params.weatherOverride) {
        snowAccumulation = 0;
    } else if (rawSnowDepthM > 0.002) {
        // Real snow depth: 0.01m (~0.4") light dusting -> 0.16m (~6"+) full winter blanket
        snowAccumulation = Math.min(1, Math.pow(rawSnowDepthM / 0.16, 0.72));
    } else if (weather === "snow" || rawSnowfallCm > 0.05) {
        snowAccumulation = Math.min(0.85, 0.38 + rawSnowfallCm * 0.22);
    }

    let wetness = 0;
    if (snowAccumulation < 0.25) {
        if (weather === "storm") {
            wetness = 1.0;
        } else if (weather === "rain") {
            wetness = Math.min(1, 0.72 + rawRainMm * 0.08);
        } else if (rawRainMm > 0.05) {
            wetness = Math.min(0.95, 0.45 + rawRainMm * 0.15);
        } else if (weather === "fog") {
            wetness = 0.28;
        }
    }

    let precipIntensity = 0;
    if (weather === "storm") {
        precipIntensity = 1.0;
    } else if (weather === "rain") {
        precipIntensity = Math.min(1, Math.max(0.55, 0.4 + rawRainMm * 0.15));
    } else if (weather === "snow") {
        precipIntensity = Math.min(1, Math.max(0.58, 0.42 + rawSnowfallCm * 0.2));
    } else if (rawRainMm > 0.1 || rawSnowfallCm > 0.05) {
        precipIntensity = 0.35;
    }

    const weatherCloudCover: Record<TwinWeatherKind, number> = {
        clear: 0.14,
        partly_cloudy: 0.48,
        overcast: 0.88,
        fog: 0.72,
        rain: 0.92,
        snow: 0.86,
        storm: 0.98,
    };
    const cloudCover = weatherCloudCover[weather];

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

    // Smooth star visibility: 0 above +2° solar alt, 1 below -11° solar alt, attenuated by clouds
    const twilightDarkness = Math.max(0, Math.min(1, (2 - altDeg) / 13));
    const starVisibility = Math.max(0, twilightDarkness * (1 - cloudCover * 0.82));

    // House center in glTF Y-up meters is around (13.1, 3.0, -4.5)
    // glTF axes: +X = East, -Z = North, +Y = Up
    const dist = 54;
    let sunPosition: [number, number, number];
    if (phase === "night") {
        // When the real Moon is above the horizon, cast moonlight from the actual lunar azimuth/elevation!
        if (moon.altDeg > 4 && moon.illumination > 0.08) {
            const moonAltRad = Math.max(10, moon.altDeg) * (Math.PI / 180);
            const moonAzRad = moon.azDeg * (Math.PI / 180);
            const horiz = dist * Math.cos(moonAltRad);
            sunPosition = [
                13.1 + horiz * Math.sin(moonAzRad),
                Math.max(9, dist * Math.sin(moonAltRad)),
                -4.5 - horiz * Math.cos(moonAzRad),
            ];
        } else {
            // Subtle starlight fill angle when Moon is below horizon or New Moon
            sunPosition = [13.1 - 24, 30, -4.5 + 32];
        }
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
    const celestial = {
        moon,
        latitudeDeg,
        lstDeg,
        cloudCover,
        starVisibility,
        snowAccumulation,
        wetness,
        precipIntensity,
        windSpeedMph,
    };

    if (phase === "night") {
        const skyByWeather: Record<TwinWeatherKind, string> = {
            clear: "#030712",
            partly_cloudy: "#070d1b",
            overcast: "#0c1220",
            fog: "#111824",
            rain: "#080d16",
            snow: "#111a2c",
            storm: "#04070e",
        };
        const moonVisible = moon.altDeg > 2;
        const moonFactor = moonVisible ? 0.06 + 0.16 * moon.illumination : 0.05;
        return {
            phase,
            weather,
            label: `Night · ${weatherLabel(weather)} · ${moon.phaseName}`,
            sunAltDeg: altDeg,
            sunAzDeg: azDeg,
            sunPosition,
            sunHex: "#8fb6ff",
            sunIntensity: moonFactor * Math.max(0.45, sunScale),
            hemiSkyHex: "#1a2d54",
            hemiGroundHex: "#05070c",
            hemiIntensity: 0.13 + (moonVisible ? 0.06 * moon.illumination : 0.01),
            rimHex: "#3b558a",
            rimIntensity: 0.07,
            skyHex: skyByWeather[weather],
            fogDensity: fogDensity * 1.15,
            envIntensity: 0.04,
            exposure: 0.88,
            isNight: true,
            ...celestial,
        };
    }

    if (phase === "dawn" || phase === "dusk") {
        const isCloudy = weather !== "clear" && weather !== "partly_cloudy";
        // Smooth twilight ramp (0 at -4° astronomical edge -> 1 at +6° sunrise/sunset)
        const tw = Math.max(0, Math.min(1, (altDeg + 4) / 10));
        return {
            phase,
            weather,
            label: `${phase === "dawn" ? "Dawn" : "Dusk"} · ${weatherLabel(weather)}`,
            sunAltDeg: altDeg,
            sunAzDeg: azDeg,
            sunPosition,
            sunHex: isCloudy ? "#d8a48f" : "#ff9452",
            sunIntensity: (0.18 + tw * 1.15) * sunScale,
            hemiSkyHex: isCloudy ? "#3c4559" : "#565a8a",
            hemiGroundHex: "#151218",
            hemiIntensity: 0.22 + tw * 0.38,
            rimHex: "#627bb5",
            rimIntensity: 0.1 + tw * 0.16,
            skyHex: isCloudy ? "#202736" : phase === "dawn" ? "#2e2847" : "#1e1b36",
            fogDensity,
            envIntensity: 0.08 + tw * 0.2,
            exposure: 0.9 + tw * 0.08,
            isNight: altDeg < -1.5,
            ...celestial,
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
            sunHex: isCloudy ? "#f3d8bc" : "#ffb56b",
            sunIntensity: 1.85 * sunScale,
            hemiSkyHex: isCloudy ? "#7e8ea3" : "#8faed9",
            hemiGroundHex: "#302720",
            hemiIntensity: 0.62,
            rimHex: "#8da8de",
            rimIntensity: 0.28,
            skyHex: isCloudy ? "#404b5c" : "#445775",
            fogDensity,
            envIntensity: 0.34,
            exposure: 1.02,
            isNight: false,
            ...celestial,
        };
    }

    // Daytime ("day")
    const daySkyByWeather: Record<TwinWeatherKind, string> = {
        clear: "#4a7ab8",
        partly_cloudy: "#5678a3",
        overcast: "#566270",
        fog: "#758291",
        rain: "#404c5e",
        snow: "#78889b",
        storm: "#2c3645",
    };
    const dayHemiSkyByWeather: Record<TwinWeatherKind, string> = {
        clear: "#c4ddff",
        partly_cloudy: "#cddcf0",
        overcast: "#c5cfd9",
        fog: "#d4dce6",
        rain: "#a0afc0",
        snow: "#dfe7f0",
        storm: "#7e8b9e",
    };

    return {
        phase,
        weather,
        label: `Day · ${weatherLabel(weather)}`,
        sunAltDeg: altDeg,
        sunAzDeg: azDeg,
        sunPosition,
        sunHex: weather === "clear" || weather === "partly_cloudy" ? "#fff3dc" : "#d8e2ed",
        sunIntensity: 2.15 * sunScale,
        hemiSkyHex: dayHemiSkyByWeather[weather],
        hemiGroundHex: weather === "snow" ? "#606a76" : "#3a332b",
        hemiIntensity: weather === "overcast" || weather === "snow" ? 0.95 : 0.72,
        rimHex: "#b8caf0",
        rimIntensity: 0.26,
        skyHex: daySkyByWeather[weather],
        fogDensity,
        envIntensity: weather === "storm" || weather === "rain" ? 0.28 : 0.42,
        exposure: weather === "storm" ? 0.94 : 1.04,
        isNight: false,
        ...celestial,
    };
}
