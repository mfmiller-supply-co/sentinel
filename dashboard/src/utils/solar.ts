export type SolarEventKind = "sunrise" | "sunset";

/**
 * Computes official local sunrise or sunset (solar zenith 90.833°, NOAA equations)
 * for a given date and WGS-84 coordinates, plus an optional minute offset.
 */
export function computeSolarTime(
    date: Date,
    latitude: number,
    longitude: number,
    event: SolarEventKind,
    offsetMinutes = 0,
): Date | null {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90) {
        return null;
    }
    const startOfYearUtc = Date.UTC(date.getFullYear(), 0, 1);
    const todayUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    const dayOfYear = Math.floor((todayUtc - startOfYearUtc) / 86_400_000) + 1;

    const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);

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

    const degToRad = Math.PI / 180;
    const latRad = latitude * degToRad;
    const zenithRad = 90.833 * degToRad;

    const cosHa =
        Math.cos(zenithRad) / (Math.cos(latRad) * Math.cos(decl)) - Math.tan(latRad) * Math.tan(decl);
    if (cosHa < -1 || cosHa > 1) {
        return null;
    }
    const haDeg = Math.acos(cosHa) / degToRad;

    const utcMinutes =
        event === "sunrise" ? 720 - 4 * (longitude + haDeg) - eqtime : 720 - 4 * (longitude - haDeg) - eqtime;

    const totalMs = Math.round(utcMinutes * 60_000) + offsetMinutes * 60_000;
    return new Date(todayUtc + totalMs);
}

export function formatSolarClock(dt: Date | null): string {
    if (!dt || Number.isNaN(dt.getTime())) return "—";
    return dt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatSolarLabel(event: SolarEventKind, offsetMinutes: number): string {
    const base = event === "sunrise" ? "Sunrise" : "Sunset";
    if (offsetMinutes === 0) return base;
    if (offsetMinutes < 0) return `${base} −${Math.abs(offsetMinutes)}m`;
    return `${base} +${offsetMinutes}m`;
}

export function buildSolarScheduleExpr(event: SolarEventKind, offsetMinutes: number, days: string[]): string {
    const clamped = Math.max(-180, Math.min(180, Math.round(offsetMinutes)));
    const offsetStr = clamped === 0 ? "" : clamped > 0 ? `+${clamped}` : `${clamped}`;
    const daySuffix = days.length === 0 || days.length === 7 ? "" : `@${days.join(",")}`;
    return `${event}${offsetStr}${daySuffix}`;
}
