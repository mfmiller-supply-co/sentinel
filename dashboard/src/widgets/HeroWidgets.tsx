import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { SentinelLogo } from "../components/SentinelLogo";
import { WeatherHeroAtmosphere } from "../components/weather/WeatherParticleCanvas";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import type { WidgetInstance } from "../api/client";

export type FlipCalendarTheme = "accent" | "crimson" | "graphite";

export async function resizeWorkspaceIconToDataUrl(file: File): Promise<string> {
    const imgUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("Could not read image file"));
            el.src = imgUrl;
        });
        const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - side) / 2));
        const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - side) / 2));

        const targetSize = 192;
        const canvas = document.createElement("canvas");
        canvas.width = targetSize;
        canvas.height = targetSize;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Browser image processing unavailable");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);

        const webp = canvas.toDataURL("image/webp", 0.9);
        if (webp.startsWith("data:image/webp;base64,") && webp.length < 220_000) {
            return webp;
        }
        return canvas.toDataURL("image/png");
    } finally {
        URL.revokeObjectURL(imgUrl);
    }
}

function getIsoWeekNumber(date: Date): number {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

/**
 * Customizable Workspace Identity card:
 * Left: uploaded custom icon (or Sentinel emblem by default)
 * Right: workspace / household name + dynamic greeting or custom tagline.
 */
export function WorkspaceBrandWidget({
    widget,
    fallbackName = "Sentinel",
    compact = false,
}: {
    widget: WidgetInstance;
    fallbackName?: string;
    compact?: boolean;
}) {
    const customName =
        typeof widget.config.name === "string" && widget.config.name.trim().length > 0
            ? widget.config.name.trim()
            : fallbackName;
    const customSubtitle = typeof widget.config.subtitle === "string" ? widget.config.subtitle.trim() : "";
    const showGreeting = widget.config.show_greeting !== false;
    const iconDataUrl =
        typeof widget.config.icon_data_url === "string" &&
        widget.config.icon_data_url.startsWith("data:image/")
            ? widget.config.icon_data_url
            : null;
    const iconBg =
        widget.config.icon_style === "plain"
            ? "bg-transparent border-transparent shadow-none"
            : "border border-[var(--border-subtle)]/90 bg-[var(--bg-canvas)]/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]";

    const [hour, setHour] = useState(() => new Date().getHours());
    useEffect(() => {
        const id = window.setInterval(() => setHour(new Date().getHours()), 300_000);
        return () => window.clearInterval(id);
    }, []);
    const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    const subline = customSubtitle || (showGreeting ? greeting : "");

    return (
        <div className={`flex min-w-0 items-center ${compact ? "gap-3" : "gap-3.5"}`}>
            <div
                className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-2xl ${iconBg} ${
                    compact ? "h-12 w-12" : "h-14 w-14"
                }`}
            >
                {iconDataUrl ? (
                    <img src={iconDataUrl} alt={customName} className="h-full w-full object-cover" />
                ) : (
                    <SentinelLogo size={compact ? 30 : 34} />
                )}
            </div>
            <div className="min-w-0 flex-1">
                {subline && (
                    <div className="truncate text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--accent)]">
                        {subline}
                    </div>
                )}
                <div
                    className={`truncate font-semibold tracking-tight text-[var(--text-primary)] ${
                        compact ? "text-[18px] leading-snug" : "text-[22px] leading-tight"
                    }`}
                >
                    {customName}
                </div>
            </div>
        </div>
    );
}

/**
 * Tactile split-flap Flip Calendar card:
 * Displays a sculpted mechanical page leaf (month banner, binding rings, split-flap hinge,
 * bold tabular day number) paired with weekday, month/year, and optional live clock or week badge.
 */
export function FlipCalendarWidget({
    widget,
    compact = false,
}: {
    widget: WidgetInstance;
    compact?: boolean;
}) {
    const [now, setNow] = useState(() => new Date());
    const showTime = widget.config.show_time === true;
    const showWeek = widget.config.show_week !== false;
    const styleKey: FlipCalendarTheme =
        widget.config.calendar_style === "crimson" || widget.config.calendar_style === "graphite"
            ? widget.config.calendar_style
            : "accent";

    useEffect(() => {
        const ms = showTime ? 15_000 : 60_000;
        const id = window.setInterval(() => setNow(new Date()), ms);
        return () => window.clearInterval(id);
    }, [showTime]);

    const monthShort = now.toLocaleDateString([], { month: "short" }).toUpperCase();
    const monthLong = now.toLocaleDateString([], { month: "long" });
    const weekdayLong = now.toLocaleDateString([], { weekday: "long" });
    const dayNum = String(now.getDate()).padStart(2, "0");
    const year = now.getFullYear();
    const weekNum = getIsoWeekNumber(now);
    const timeLabel = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

    const headerStyle =
        styleKey === "crimson"
            ? {
                  background:
                      "linear-gradient(180deg, var(--status-err) 0%, color-mix(in srgb, var(--status-err) 74%, var(--bg-canvas)) 100%)",
                  color: "var(--accent-fg)",
              }
            : styleKey === "graphite"
              ? {
                    background: "linear-gradient(180deg, var(--bg-elevated) 0%, var(--bg-subtle) 100%)",
                    color: "var(--text-primary)",
                }
              : {
                    background:
                        "linear-gradient(180deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 78%, var(--bg-canvas)) 100%)",
                    color: "var(--accent-fg)",
                };

    return (
        <div className={`flex min-w-0 items-center ${compact ? "gap-3" : "gap-3.5"}`}>
            {/* Mechanical Flip-Calendar Leaf */}
            <div
                aria-hidden="true"
                className={`relative shrink-0 select-none overflow-hidden rounded-xl border border-[var(--border-strong)]/80 bg-[var(--bg-canvas)] shadow-[0_6px_14px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.12)] ${
                    compact ? "h-[54px] w-[52px]" : "h-[60px] w-[58px]"
                }`}
            >
                {/* Twin metallic binder grommets */}
                <span className="absolute top-[3px] left-[9px] z-20 h-1.5 w-1.5 rounded-full bg-black/45 ring-1 ring-white/35" />
                <span className="absolute top-[3px] right-[9px] z-20 h-1.5 w-1.5 rounded-full bg-black/45 ring-1 ring-white/35" />

                {/* Month banner */}
                <div
                    style={headerStyle}
                    className="flex h-[18px] items-center justify-center pt-[2px] font-mono text-[9.5px] font-bold tracking-[0.14em]"
                >
                    {monthShort}
                </div>

                {/* Split-flap day leaf */}
                <div className="relative flex flex-1 items-center justify-center bg-[var(--bg-surface)] py-0.5">
                    {/* Upper flap soft specular highlight */}
                    <span className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/[0.08] to-transparent" />
                    {/* Lower flap subtle shading */}
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/[0.14] to-transparent" />
                    {/* Center split-flap hinge crease + side notches */}
                    <span className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-px -translate-y-1/2 bg-black/40 shadow-[0_1px_0_rgba(255,255,255,0.1)]" />
                    <span className="pointer-events-none absolute top-1/2 left-0 z-10 h-1.5 w-[3px] -translate-y-1/2 rounded-r-sm bg-[var(--bg-canvas)]" />
                    <span className="pointer-events-none absolute top-1/2 right-0 z-10 h-1.5 w-[3px] -translate-y-1/2 rounded-l-sm bg-[var(--bg-canvas)]" />

                    <span
                        className={`relative z-0 font-mono font-bold leading-none tabular-nums tracking-tight text-[var(--text-primary)] ${
                            compact ? "text-[22px] pt-[5px] pb-[6px]" : "text-[25px] pt-[6px] pb-[7px]"
                        }`}
                    >
                        {dayNum}
                    </span>
                </div>
            </div>

            {/* Day / Month / Optional Clock & Week Details */}
            <div className="min-w-0 flex-1 leading-tight">
                <div className="truncate text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                    {weekdayLong}
                </div>
                <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                    {monthLong} {year}
                </div>
                {(showTime || showWeek) && (
                    <div className="mt-1 flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                        {showTime && <span className="font-semibold text-[var(--accent)]">{timeLabel}</span>}
                        {showTime && showWeek && <span>·</span>}
                        {showWeek && <span>Wk {weekNum}</span>}
                    </div>
                )}
            </div>
        </div>
    );
}

/**
 * Compact Hero Weather card (for the customizable top Hero Widget Strip) matching
 * the visual weight and height of WorkspaceBrandWidget & FlipCalendarWidget.
 */
export function HeroWeatherCard({
    widget,
    editMode = false,
}: {
    widget: WidgetInstance;
    editMode?: boolean;
}) {
    const hasCustomCoords =
        typeof widget.config.latitude === "number" &&
        typeof widget.config.longitude === "number" &&
        widget.config.latitude !== 40.7128;

    const { location, configured, data, isLoading } = useLocalWeather(
        hasCustomCoords
            ? {
                  label: typeof widget.config.label === "string" ? widget.config.label : "Home",
                  latitude: Number(widget.config.latitude),
                  longitude: Number(widget.config.longitude),
                  unit: widget.config.unit === "C" ? "C" : "F",
              }
            : undefined,
    );

    if (!configured) {
        return (
            <div className="flex min-w-0 items-center gap-3 text-[12px] text-[var(--text-muted)]">
                <span className="truncate">Configure your city to show weather</span>
            </div>
        );
    }
    if (isLoading || !data) {
        return (
            <div className="flex min-w-0 items-center gap-3">
                <div className="sentinel-shimmer h-12 w-12 shrink-0 rounded-2xl" />
                <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="sentinel-shimmer h-4 w-24 rounded-md" />
                    <div className="sentinel-shimmer h-3 w-32 rounded-md" />
                </div>
            </div>
        );
    }

    const cond = describeWmoCode(data.current.weatherCode);
    const today = data.daily[0];
    const showDetails = widget.config.show_details !== false;
    const isCompact = widget.presentation === "compact";
    const isExpanded = widget.presentation === "expanded";
    const windUnit = location.unit === "C" ? "km/h" : "mph";
    const windMph = location.unit === "C" ? data.current.windSpeed / 1.60934 : data.current.windSpeed;
    const isDayNow = data.current.isDay ?? true;

    const content = (
        <div
            className={`relative flex min-w-0 items-center overflow-hidden rounded-2xl border border-[var(--border-subtle)]/65 bg-[var(--bg-subtle)]/35 ${
                isCompact ? "gap-2.5 px-3 py-2" : "gap-3 px-3.5 py-2.5"
            }`}
        >
            <WeatherHeroAtmosphere
                weatherCode={data.current.weatherCode}
                isDay={isDayNow}
                windSpeedMph={windMph}
                variant="compact"
            />
            <div className="relative z-10 min-w-0 flex-1 leading-tight">
                <div className="flex items-baseline gap-2">
                    <span
                        className={`font-mono font-bold tabular-nums text-[var(--text-primary)] ${
                            isCompact ? "text-[20px]" : isExpanded ? "text-[26px]" : "text-[23px]"
                        }`}
                    >
                        {data.current.temperature}°{location.unit}
                    </span>
                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-secondary)]">
                        {cond.label}
                    </span>
                </div>
                {showDetails && (
                    <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                        {location.label}
                        {today ? ` · H ${today.max}° L ${today.min}°` : ""}
                        {isExpanded
                            ? ` · Feels ${data.current.apparentTemperature}° · ${data.current.windSpeed} ${windUnit}`
                            : ""}
                    </div>
                )}
            </div>
            {!editMode && (
                <ChevronRight className="relative z-10 h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-60 transition group-hover:translate-x-0.5 group-hover:text-[var(--accent)] group-hover:opacity-100" />
            )}
        </div>
    );

    if (editMode) return content;

    return (
        <Link
            to="/weather"
            aria-label={`Open Weather & Radar for ${location.label}`}
            className="group block min-w-0 rounded-xl no-underline outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
            {content}
        </Link>
    );
}
