import type { WeatherForecastResponse, WeatherMinutelyPoint } from "../../api/client";
import { describeWmoCode } from "../../hooks/useLocalWeather";

export function toUnitTemp(tempF: number, unit: "F" | "C"): number {
    return unit === "C" ? Math.round(((tempF - 32) * 5) / 9) : Math.round(tempF);
}

export function toUnitTempPrecise(tempF: number, unit: "F" | "C"): number {
    const val = unit === "C" ? ((tempF - 32) * 5) / 9 : tempF;
    return Math.round(val * 10) / 10;
}

export function toUnitWind(mph: number, unit: "F" | "C"): number {
    return unit === "C" ? Math.round(mph * 1.60934) : Math.round(mph);
}

export function toUnitPrecip(inches: number, unit: "F" | "C"): string {
    if (unit === "C") {
        const mm = inches * 25.4;
        return mm < 0.1 && mm > 0 ? "<0.1 mm" : `${mm.toFixed(1)} mm`;
    }
    return inches < 0.01 && inches > 0 ? "<0.01 in" : `${inches.toFixed(2)} in`;
}

export function toCardinal(deg?: number | null): string {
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

export function describeBeaufort(mph: number): { scale: number; label: string } {
    if (mph < 1) return { scale: 0, label: "Calm" };
    if (mph < 4) return { scale: 1, label: "Light Air" };
    if (mph < 8) return { scale: 2, label: "Light Breeze" };
    if (mph < 13) return { scale: 3, label: "Gentle Breeze" };
    if (mph < 19) return { scale: 4, label: "Moderate Breeze" };
    if (mph < 25) return { scale: 5, label: "Fresh Breeze" };
    if (mph < 32) return { scale: 6, label: "Strong Breeze" };
    if (mph < 39) return { scale: 7, label: "Near Gale" };
    if (mph < 47) return { scale: 8, label: "Gale" };
    return { scale: 9, label: "Strong Gale" };
}

export function describeAqi(aqi?: number | null): {
    label: string;
    detail: string;
    color: string;
    pct: number;
} {
    if (typeof aqi !== "number" || !Number.isFinite(aqi)) {
        return { label: "Unavailable", detail: "No AQI feed", color: "var(--text-muted)", pct: 0 };
    }
    const pct = Math.max(3, Math.min(98, (aqi / 250) * 100));
    if (aqi <= 50)
        return { label: "Good", detail: "Clean air — ideal outdoors", color: "var(--status-ok)", pct };
    if (aqi <= 100)
        return { label: "Moderate", detail: "Acceptable for most people", color: "var(--status-warn)", pct };
    if (aqi <= 150)
        return {
            label: "Sensitive",
            detail: "Limit prolonged heavy exertion",
            color: "var(--accent)",
            pct,
        };
    if (aqi <= 200)
        return { label: "Unhealthy", detail: "Reduce outdoor activity", color: "var(--status-err)", pct };
    return { label: "Very Unhealthy", detail: "Stay indoors & filter air", color: "var(--chart-4)", pct };
}

export function describeUv(uv?: number | null): {
    label: string;
    advice: string;
    color: string;
    pct: number;
} {
    if (typeof uv !== "number" || !Number.isFinite(uv)) {
        return { label: "—", advice: "Unavailable", color: "var(--text-muted)", pct: 0 };
    }
    const pct = Math.max(3, Math.min(98, (uv / 11) * 100));
    if (uv < 3) return { label: "Low", advice: "No protection needed", color: "var(--status-ok)", pct };
    if (uv < 6)
        return { label: "Moderate", advice: "Sunglasses & SPF 30+", color: "var(--status-warn)", pct };
    if (uv < 8) return { label: "High", advice: "Seek shade midday · SPF 30+", color: "var(--accent)", pct };
    if (uv < 11)
        return { label: "Very High", advice: "Extra sun protection needed", color: "var(--status-err)", pct };
    return { label: "Extreme", advice: "Avoid direct sun 10a–4p", color: "var(--chart-4)", pct };
}

export function describeDewPoint(dpF?: number | null): {
    label: string;
    detail: string;
    pct: number;
    color: string;
} {
    if (typeof dpF !== "number" || !Number.isFinite(dpF)) {
        return { label: "—", detail: "Unavailable", pct: 0, color: "var(--text-muted)" };
    }
    const pct = Math.max(4, Math.min(96, ((dpF - 15) / 65) * 100));
    if (dpF < 35) return { label: "Crisp", detail: "Very dry, crisp air", pct, color: "var(--status-info)" };
    if (dpF < 50) return { label: "Dry", detail: "Dry & comfortable", pct, color: "var(--status-ok)" };
    if (dpF < 60) return { label: "Ideal", detail: "Comfortable outdoors", pct, color: "var(--chart-6)" };
    if (dpF < 66) return { label: "Noticeable", detail: "Slightly humid", pct, color: "var(--status-warn)" };
    if (dpF < 72) return { label: "Muggy", detail: "Sticky & humid", pct, color: "var(--accent)" };
    return { label: "Oppressive", detail: "Very heavy humidity", pct, color: "var(--status-err)" };
}

export function describePressure(
    inhg?: number | null,
    trend?: string | null,
): { summary: string; pct: number } {
    if (typeof inhg !== "number" || !Number.isFinite(inhg)) {
        return { summary: "Mean sea-level pressure", pct: 50 };
    }
    // Gauge spans 29.20 inHg (stormy low) to 30.80 inHg (strong high)
    const pct = Math.max(2, Math.min(98, ((inhg - 29.2) / 1.6) * 100));
    const t = (trend ?? "").toLowerCase();
    if (t === "falling") {
        return {
            summary: inhg < 29.85 ? "Low & falling — storm system nearby" : "Falling — front approaching",
            pct,
        };
    }
    if (t === "rising") {
        return {
            summary: inhg > 30.1 ? "High & rising — crisp, clearing skies" : "Rising — conditions improving",
            pct,
        };
    }
    if (inhg >= 30.15) return { summary: "High pressure — settled, fair weather", pct };
    if (inhg <= 29.8) return { summary: "Low pressure — unsettled pattern", pct };
    return { summary: "Steady normal pressure", pct };
}

export function formatIsoClock(iso?: string | null): string {
    if (!iso) return "—";
    const parsed = new Date(iso);
    if (!Number.isFinite(parsed.getTime())) return "—";
    return parsed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatHourShort(iso: string, idx: number): string {
    if (idx === 0) return "Now";
    const parsed = new Date(iso);
    if (!Number.isFinite(parsed.getTime())) return iso.slice(11, 16);
    return parsed.toLocaleTimeString([], { hour: "numeric" });
}

export function formatDayShort(dateStr: string, idx: number): { main: string; sub: string } {
    const parsed = new Date(`${dateStr}T12:00:00`);
    const sub = parsed.toLocaleDateString([], { month: "short", day: "numeric" });
    if (idx === 0) return { main: "Today", sub };
    if (idx === 1) return { main: "Tomorrow", sub };
    return { main: parsed.toLocaleDateString([], { weekday: "short" }), sub };
}

export function formatDurationHM(seconds?: number | null): string {
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "—";
    const h = Math.floor(seconds / 3600);
    const m = Math.round((seconds % 3600) / 60);
    return `${h}h ${m}m`;
}

export function computeGoldenHour(sunsetIso?: string | null): string {
    if (!sunsetIso) return "—";
    const ms = Date.parse(sunsetIso);
    if (!Number.isFinite(ms)) return "—";
    return new Date(ms - 45 * 60_000).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

export interface MoonPhaseInfo {
    /** 0 = New Moon, 0.25 = First Quarter, 0.5 = Full Moon, 0.75 = Last Quarter */
    phase: number;
    illuminationPct: number;
    name: string;
    daysToFull: number;
    daysToNew: number;
}

/** Deterministic astronomical lunar phase calculation (synodic period 29.53058867d). */
export function computeMoonPhase(date: Date = new Date()): MoonPhaseInfo {
    const synodic = 29.53058867;
    // Known new moon reference: 2000-01-06 18:14 UTC
    const refMs = Date.UTC(2000, 0, 6, 18, 14, 0);
    const daysSince = (date.getTime() - refMs) / 86_400_000;
    const cycles = daysSince / synodic;
    const phase = ((cycles % 1) + 1) % 1;
    const illuminationPct = Math.round(((1 - Math.cos(phase * 2 * Math.PI)) / 2) * 100);
    const ageDays = phase * synodic;
    const fullAge = synodic / 2;
    const daysToFull = Math.round(ageDays <= fullAge ? fullAge - ageDays : synodic - ageDays + fullAge);
    const daysToNew = Math.round(synodic - ageDays);

    let name = "New Moon";
    if (phase < 0.03 || phase >= 0.97) name = "New Moon";
    else if (phase < 0.22) name = "Waxing Crescent";
    else if (phase < 0.28) name = "First Quarter";
    else if (phase < 0.47) name = "Waxing Gibbous";
    else if (phase < 0.53) name = "Full Moon";
    else if (phase < 0.72) name = "Waning Gibbous";
    else if (phase < 0.78) name = "Last Quarter";
    else name = "Waning Crescent";

    return { phase, illuminationPct, name, daysToFull, daysToNew };
}

function tempToColor(tempF: number): string {
    if (tempF <= 20) return "#60a5fa";
    if (tempF <= 35) return "#38bdf8";
    if (tempF <= 50) return "#22d3ee";
    if (tempF <= 64) return "#34d399";
    if (tempF <= 76) return "#fbbf24";
    if (tempF <= 88) return "#f97316";
    return "#ef4444";
}

export function buildTempBarGradient(minF: number, maxF: number): string {
    const midF = (minF + maxF) / 2;
    return `linear-gradient(90deg, ${tempToColor(minF)} 0%, ${tempToColor(midF)} 55%, ${tempToColor(maxF)} 100%)`;
}

export interface MinutelyNowcastSummary {
    hasPrecip: boolean;
    isSnow: boolean;
    headline: string;
    subline: string;
    peakInHr: number;
    buckets: Array<{
        label: string;
        precipInHr: number;
        snowIn: number;
        intensity: "none" | "light" | "moderate" | "heavy";
        pct: number;
    }>;
}

export function analyzeMinutelyNowcast(
    points: WeatherMinutelyPoint[] | undefined,
    unit: "F" | "C",
): MinutelyNowcastSummary {
    const slice = (points ?? []).slice(0, 8);
    const buckets = slice.map((p, idx) => {
        const rateInHr = p.precip_in * 4; // 15-min accumulation × 4 = hourly rate
        const snow = p.snowfall_in ?? 0;
        let intensity: "none" | "light" | "moderate" | "heavy" = "none";
        if (rateInHr >= 0.3) intensity = "heavy";
        else if (rateInHr >= 0.1) intensity = "moderate";
        else if (rateInHr >= 0.008) intensity = "light";
        const pct =
            rateInHr <= 0 ? 0 : Math.max(18, Math.min(100, Math.round(Math.sqrt(rateInHr / 0.35) * 100)));
        const mins = idx * 15;
        const label =
            mins === 0
                ? "Now"
                : mins < 60
                  ? `+${mins}m`
                  : mins % 60 === 0
                    ? `${mins / 60}h`
                    : `${Math.floor(mins / 60)}h${mins % 60}`;
        return {
            label,
            precipInHr: rateInHr,
            snowIn: snow,
            intensity,
            pct,
        };
    });

    const firstWetIdx = buckets.findIndex((b) => b.intensity !== "none");
    const lastWetIdx = buckets.reduce((acc, b, i) => (b.intensity !== "none" ? i : acc), -1);
    const peakInHr = buckets.reduce((m, b) => Math.max(m, b.precipInHr), 0);
    const isSnow = buckets.some((b) => b.snowIn > 0.005);
    const kindWord = isSnow ? "Snow" : "Rain";

    if (firstWetIdx === -1) {
        return {
            hasPrecip: false,
            isSnow: false,
            headline: "Dry for the next 2 hours",
            subline: "No measurable precipitation expected across the next 8 fifteen-minute intervals.",
            peakInHr: 0,
            buckets,
        };
    }

    const peakLabel = unit === "C" ? `${(peakInHr * 25.4).toFixed(1)} mm/hr` : `${peakInHr.toFixed(2)} in/hr`;
    const intensityWord = peakInHr >= 0.3 ? "Heavy" : peakInHr >= 0.1 ? "Moderate" : "Light";

    if (firstWetIdx === 0) {
        if (lastWetIdx < buckets.length - 1) {
            const stopMins = (lastWetIdx + 1) * 15;
            return {
                hasPrecip: true,
                isSnow,
                headline: `${intensityWord} ${kindWord.toLowerCase()} tapering off in ~${stopMins} min`,
                subline: `Peak rate around ${peakLabel} before clearing.`,
                peakInHr,
                buckets,
            };
        }
        return {
            hasPrecip: true,
            isSnow,
            headline: `${intensityWord} ${kindWord.toLowerCase()} continuing for the next 2 hours`,
            subline: `Peak intensity near ${peakLabel}.`,
            peakInHr,
            buckets,
        };
    }

    const startMins = firstWetIdx * 15;
    return {
        hasPrecip: true,
        isSnow,
        headline: `${intensityWord} ${kindWord.toLowerCase()} starting in ~${startMins} min`,
        subline: `Expected peak rate around ${peakLabel}.`,
        peakInHr,
        buckets,
    };
}

export function buildPlainEnglishSummary(forecast: WeatherForecastResponse, unit: "F" | "C"): string {
    const cur = forecast.current;
    const today = forecast.daily[0];
    const hourly24 = forecast.hourly.slice(0, 24);
    const cond = describeWmoCode(cur.weather_code).label.toLowerCase();
    const speedUnit = unit === "C" ? "km/h" : "mph";

    const parts: string[] = [];

    if (today) {
        let peakHour = hourly24[0];
        for (const h of hourly24.slice(0, 14)) {
            if (peakHour && h.temp_f > peakHour.temp_f) peakHour = h;
        }
        const hiStr = `${toUnitTemp(today.temp_max_f, unit)}°`;
        const loStr = `${toUnitTemp(today.temp_min_f, unit)}°`;
        const peakClock = peakHour ? formatIsoClock(peakHour.time) : null;
        if (cur.is_day && peakClock && cur.temp_f < today.temp_max_f - 3) {
            parts.push(
                `${cond.charAt(0).toUpperCase()}${cond.slice(1)} right now, climbing to ${hiStr} around ${peakClock} before dipping to ${loStr} tonight.`,
            );
        } else {
            parts.push(
                `${cond.charAt(0).toUpperCase()}${cond.slice(1)} right now with a high of ${hiStr} and overnight low near ${loStr}.`,
            );
        }
    }

    const nextRain = hourly24.find(
        (h, i) => i > 0 && ((h.precip_prob_pct ?? 0) >= 45 || (h.precip_in ?? 0) >= 0.02),
    );
    const windSpeed = toUnitWind(cur.wind_speed_mph, unit);
    const gustSpeed = typeof cur.wind_gust_mph === "number" ? toUnitWind(cur.wind_gust_mph, unit) : null;

    if (nextRain) {
        const rainCode = describeWmoCode(nextRain.weather_code).label.toLowerCase();
        parts.push(
            `Watch for ${rainCode} around ${formatIsoClock(nextRain.time)} (${Math.round(nextRain.precip_prob_pct ?? 0)}% chance).`,
        );
    } else if (gustSpeed !== null && cur.wind_gust_mph && cur.wind_gust_mph >= 20) {
        parts.push(
            `Breezy ${toCardinal(cur.wind_dir_deg)} winds at ${windSpeed} ${speedUnit} with gusts to ${gustSpeed} ${speedUnit}; staying dry through the next 24h.`,
        );
    } else {
        parts.push("Dry skies holding through the next 24 hours with calm-to-light winds.");
    }

    return parts.join(" ");
}

export interface ActivityReadinessItem {
    id: string;
    label: string;
    status: string;
    detail: string;
    tone: "ok" | "warn" | "err";
}

export function computeActivityReadiness(
    forecast: WeatherForecastResponse,
    unit: "F" | "C",
): ActivityReadinessItem[] {
    const cur = forecast.current;
    const aqi = forecast.air_quality?.us_aqi ?? 25;
    const isWet = (cur.precip_in ?? 0) > 0.01 || cur.weather_code >= 51;
    const tempF = cur.temp_f;
    const dewF = cur.dew_point_f ?? 50;
    const wind = cur.wind_speed_mph;
    const vis = cur.visibility_mi ?? 10;
    const clouds = cur.cloud_cover_pct ?? 50;
    const uv = cur.uv_index ?? 0;

    // 1. Outdoor / Running
    let runTone: "ok" | "warn" | "err" = "ok";
    let runStatus = "Great";
    let runDetail = "Ideal temp & air";
    if (aqi > 150 || cur.weather_code >= 95 || tempF > 95 || tempF < 15) {
        runTone = "err";
        runStatus = "Skip";
        runDetail = aqi > 150 ? `Poor AQI (${aqi})` : tempF > 95 ? "Extreme heat" : "Harsh conditions";
    } else if (isWet || wind > 20 || tempF > 82 || tempF < 36 || uv >= 8 || aqi > 100) {
        runTone = "warn";
        runStatus = "Fair";
        runDetail = isWet
            ? "Wet surfaces"
            : tempF < 36
              ? "Bundle up"
              : tempF > 82
                ? "Hydrate well"
                : wind > 20
                  ? "Windy out"
                  : "Moderate UV/AQI";
    }

    // 2. Driving
    let driveTone: "ok" | "warn" | "err" = "ok";
    let driveStatus = "Clear";
    let driveDetail = "Good road visibility";
    if (vis < 1.5 || cur.weather_code >= 95 || (cur.weather_code >= 66 && cur.weather_code <= 77)) {
        driveTone = "err";
        driveStatus = "Caution";
        driveDetail = vis < 1.5 ? `Low visibility (${vis.toFixed(1)} mi)` : "Wintry / storm roads";
    } else if (isWet || vis < 5 || (cur.wind_gust_mph ?? wind) >= 30) {
        driveTone = "warn";
        driveStatus = "Watch";
        driveDetail = isWet ? "Wet pavement" : vis < 5 ? "Reduced visibility" : "Gusty crosswinds";
    }

    // 3. Home Windows / HVAC Ventilation
    let winTone: "ok" | "warn" | "err" = "ok";
    let winStatus = "Open";
    let winDetail = "Fresh breeze";
    if (isWet || aqi > 100 || tempF < 55 || tempF > 78 || dewF > 63) {
        winTone = tempF < 40 || tempF > 88 || aqi > 150 ? "err" : "warn";
        winStatus = "Closed";
        winDetail =
            aqi > 100
                ? "Filter indoor air"
                : isWet
                  ? "Rain outside"
                  : tempF < 55
                    ? `Chilly ${toUnitTemp(tempF, unit)}°`
                    : dewF > 63
                      ? "Humid air"
                      : `Warm ${toUnitTemp(tempF, unit)}°`;
    }

    // 4. Stargazing / Sky Viewing
    const moon = computeMoonPhase();
    let skyTone: "ok" | "warn" | "err" = "ok";
    let skyStatus = "Clear";
    let skyDetail = `${Math.round(100 - clouds)}% clear · ${moon.illuminationPct}% moon`;
    if (clouds > 65 || isWet) {
        skyTone = "err";
        skyStatus = "Cloudy";
        skyDetail = `${Math.round(clouds)}% cloud cover`;
    } else if (clouds > 30) {
        skyTone = "warn";
        skyStatus = "Partly";
        skyDetail = `${Math.round(clouds)}% cloud cover`;
    }

    return [
        { id: "run", label: "Outdoor", status: runStatus, detail: runDetail, tone: runTone },
        { id: "drive", label: "Driving", status: driveStatus, detail: driveDetail, tone: driveTone },
        { id: "windows", label: "Windows", status: winStatus, detail: winDetail, tone: winTone },
        { id: "sky", label: "Sky View", status: skyStatus, detail: skyDetail, tone: skyTone },
    ];
}
