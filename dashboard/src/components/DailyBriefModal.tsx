import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
    ArrowUpRight,
    Bot,
    CalendarClock,
    Camera,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    CloudSun,
    Droplets,
    Flame,
    Globe,
    Lightbulb,
    Moon,
    RefreshCw,
    RotateCcw,
    Rss,
    Shield,
    Sparkles,
    Sun,
    Thermometer,
    Wind,
    Wrench,
    X,
} from "lucide-react";
import { api, sentinelQueries } from "../api/client";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { hapticTap } from "../pwa/nativeCapabilities";
import { LiveWeatherRadar } from "./LiveWeatherRadar";
import { RollingNumber } from "./RollingNumber";

const DAILY_BRIEF_SEEN_KEY = "sentinel.daily_brief.seen_day_v1";

export function getTodayLocalKey(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function hasSeenTodayBrief(): boolean {
    try {
        return localStorage.getItem(DAILY_BRIEF_SEEN_KEY) === getTodayLocalKey();
    } catch {
        return false;
    }
}

export function markTodayBriefSeen(): void {
    try {
        localStorage.setItem(DAILY_BRIEF_SEEN_KEY, getTodayLocalKey());
    } catch {
        // ignore private browsing quota errors
    }
}

const SLIDE_META = [
    { label: "AI Brief", accent: "var(--accent)", badge: "Daily Setup" },
    { label: "Weather", accent: "var(--status-info)", badge: "Outdoor Outlook" },
    { label: "Climate", accent: "var(--chart-1)", badge: "Indoor Comfort" },
    { label: "Security", accent: "var(--status-ok)", badge: "Overnight & LAN" },
    { label: "Schedule", accent: "var(--chart-4)", badge: "Today's Rhythm" },
    { label: "Reader", accent: "var(--status-warn)", badge: "Top Headlines" },
] as const;

const TOTAL_SLIDES = SLIDE_META.length;

function timeOfDayGreeting(): string {
    const h = new Date().getHours();
    if (h < 12) return "Good Morning";
    if (h < 17) return "Good Afternoon";
    return "Good Evening";
}

function formatClockTime(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatRuntimeMins(mins: number): string {
    const r = Math.round(mins);
    if (r < 1) return "0m";
    if (r < 60) return `${r}m`;
    const h = Math.floor(r / 60);
    const m = r % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function DailyBriefModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const navigate = useNavigate();
    const router = useRouter();
    const qc = useQueryClient();
    const [slide, setSlide] = useState(0);
    const [openedAt] = useState(() => new Date());
    const scrollAreaRef = useRef<HTMLDivElement | null>(null);
    const swipeRef = useRef<{ x: number; y: number; t: number } | null>(null);

    const { data: weather, location: weatherLoc } = useLocalWeather();
    const weatherCond = describeWmoCode(weather?.current.weatherCode ?? 0);
    const weatherSummary = weather
        ? `${weather.current.temperature}°${weatherLoc.unit} ${weatherCond.label} in ${weatherLoc.label} (feels like ${weather.current.apparentTemperature}°, humidity ${weather.current.humidity}%, high ${weather.daily[0]?.max ?? weather.current.temperature}° / low ${weather.daily[0]?.min ?? weather.current.temperature}°)`
        : undefined;

    const { data: briefing } = useQuery({
        queryKey: ["daily-briefing", 24],
        queryFn: () => api.getDailyBriefing(24),
        enabled: open,
        staleTime: 60_000,
    });

    const {
        data: aiStory,
        isLoading: aiLoading,
        isFetching: aiFetching,
    } = useQuery({
        queryKey: ["daily-brief-ai-story", getTodayLocalKey()],
        queryFn: () => api.getDailyBriefAiStory({ weather_summary: weatherSummary }),
        enabled: open,
        staleTime: 300_000,
    });

    const refreshAiMut = useMutation({
        mutationFn: () =>
            api.getDailyBriefAiStory({
                weather_summary: weatherSummary,
                force_refresh: true,
            }),
        onSuccess: (fresh) => {
            qc.setQueryData(["daily-brief-ai-story", getTodayLocalKey()], fresh);
        },
    });

    const { data: climateRuntime } = useQuery({
        queryKey: ["climate-runtime", 24],
        queryFn: () => api.getClimateRuntime(24),
        enabled: open,
        staleTime: 60_000,
    });

    const { data: telemetry } = useQuery({
        queryKey: ["telemetry-series", 24],
        queryFn: () => api.getTelemetrySeries(24),
        enabled: open,
        staleTime: 60_000,
    });

    const { data: automations = [] } = useQuery({
        ...sentinelQueries.automations(),
        enabled: open,
    });

    const { data: resources = [] } = useQuery({
        ...sentinelQueries.resources(),
        enabled: open,
    });

    const { data: unreadArticles = [] } = useQuery({
        ...sentinelQueries.feedArticles({ unread_only: true, limit: 8 }),
        enabled: open,
    });

    useEffect(() => {
        if (!open) return;
        markTodayBriefSeen();
    }, [open]);

    const goToSlide = useCallback((next: number) => {
        const clamped = Math.max(0, Math.min(TOTAL_SLIDES - 1, next));
        setSlide(clamped);
        hapticTap("light");
        scrollAreaRef.current?.scrollTo({ top: 0, behavior: "auto" });
    }, []);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowRight") goToSlide(slide + 1);
            else if (e.key === "ArrowLeft") goToSlide(slide - 1);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, slide, onClose, goToSlide]);

    const scheduledToday = useMemo(() => {
        const list: Array<{ id: string; time: string; title: string; source: string }> = [];
        for (const a of automations) {
            if (!a.enabled) continue;
            const sched = a.triggers.find((t) => t.type === "schedule");
            if (!sched || sched.type !== "schedule") continue;
            list.push({
                id: a.id,
                time: sched.expression.replace(/^local:/, ""),
                title: a.name,
                source: "Automation",
            });
        }
        for (const r of resources) {
            const st = (r.state ?? {}) as Record<string, unknown>;
            const scheds = Array.isArray(st.schedules) ? st.schedules : [];
            for (const raw of scheds) {
                if (!raw || typeof raw !== "object") continue;
                const s = raw as Record<string, unknown>;
                if (s.enabled === false || s.has_schedule === false) continue;
                const start = typeof s.start_time === "string" ? s.start_time : "";
                const nm =
                    (typeof s.display_name === "string" && s.display_name) ||
                    (typeof s.name === "string" && s.name) ||
                    "Routine";
                if (start) {
                    list.push({
                        id: `${r.id}-${nm}`,
                        time: start,
                        title: `${r.name} · ${nm}`,
                        source: "Hatch",
                    });
                }
            }
        }
        return list;
    }, [automations, resources]);

    if (!open) return null;

    const meta = SLIDE_META[slide] ?? SLIDE_META[0];
    const dateLabel = openedAt.toLocaleDateString([], {
        weekday: "long",
        month: "long",
        day: "numeric",
    });

    const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
        const t = e.touches[0];
        if (!t) return;
        swipeRef.current = { x: t.clientX, y: t.clientY, t: Date.now() };
    };

    const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
        const start = swipeRef.current;
        swipeRef.current = null;
        const t = e.changedTouches[0];
        if (!start || !t) return;
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        const dt = Date.now() - start.t;
        // Strict horizontal swipe for slide navigation; never interferes with vertical scrolling!
        if (dt < 550 && Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.45) {
            if (dx < 0 && slide < TOTAL_SLIDES - 1) goToSlide(slide + 1);
            else if (dx > 0 && slide > 0) goToSlide(slide - 1);
        }
    };

    const jumpTo = (to: string) => {
        onClose();
        if (to.includes("?") || to.includes("#")) {
            void router.navigate({ href: to });
        } else {
            void navigate({ to });
        }
    };

    const thermostats = briefing?.climate.thermostats ?? [];
    const avgIndoor =
        thermostats.length > 0
            ? thermostats.reduce((sum, t) => sum + (t.current_temp_f ?? 70), 0) / thermostats.length
            : null;
    const overdueMaint = briefing?.house.overdue_maintenance ?? [];
    const upcomingMaint = briefing?.house.upcoming_maintenance ?? [];
    const detections = briefing?.security.total_detections ?? 0;
    const highlights = briefing?.security.recent_highlights ?? [];
    const wan = telemetry?.wan;

    const modalContent = (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Sentinel Daily Brief"
            className="fixed inset-0 z-[100] flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
        >
            {/* Ambient Slide Glow */}
            <div
                className="pointer-events-none absolute inset-0 transition-all duration-700"
                style={{
                    background: `radial-gradient(ellipse 85% 55% at 50% -10%, color-mix(in srgb, ${meta.accent} 24%, transparent), transparent 68%), radial-gradient(ellipse 65% 45% at 85% 105%, color-mix(in srgb, ${meta.accent} 14%, transparent), transparent 65%)`,
                }}
            />

            {/* Top Story Progress Bar + Header */}
            <header className="safe-pt relative z-10 shrink-0 px-4 pt-3 pb-2 sm:px-6">
                <div className="mx-auto max-w-2xl space-y-2.5">
                    <div className="grid grid-cols-6 gap-1.5">
                        {SLIDE_META.map((m, idx) => (
                            <button
                                key={m.label}
                                type="button"
                                aria-label={`Slide ${idx + 1}: ${m.label}`}
                                onClick={() => goToSlide(idx)}
                                className="group flex h-3 cursor-pointer items-center"
                            >
                                <span
                                    className="block h-1 w-full rounded-full transition-all"
                                    style={{
                                        backgroundColor:
                                            idx <= slide
                                                ? meta.accent
                                                : "color-mix(in srgb, var(--text-muted) 28%, transparent)",
                                        opacity: idx === slide ? 1 : idx < slide ? 0.65 : 0.45,
                                    }}
                                />
                            </button>
                        ))}
                    </div>

                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                            <span
                                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider"
                                style={{
                                    backgroundColor: `color-mix(in srgb, ${meta.accent} 16%, transparent)`,
                                    color: meta.accent,
                                }}
                            >
                                <Sparkles className="h-3 w-3" />
                                {meta.badge}
                            </span>
                            <span className="text-[12px] text-[var(--text-muted)]">{dateLabel}</span>
                        </div>

                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={() => goToSlide(0)}
                                title="Replay from start"
                                aria-label="Replay from start"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                            >
                                <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label="Close Daily Brief"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                    </div>
                </div>
            </header>

            {/* Vertically Scrollable Slide Stage (Hero Above Fold + Deep Dive Below) */}
            <div
                ref={scrollAreaRef}
                className="relative z-10 flex-1 overflow-y-auto overscroll-contain px-4 pb-8 sm:px-6"
            >
                <div className="mx-auto max-w-2xl">
                    {/* SLIDE 0: AI Morning Executive Brief */}
                    {slide === 0 && (
                        <div className="space-y-8 py-4">
                            <section className="flex min-h-[60dvh] flex-col justify-center space-y-5">
                                <div className="inline-flex w-fit items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 py-1 text-[11.5px] text-[var(--text-secondary)]">
                                    <Bot className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>
                                        {aiStory?.source === "ai"
                                            ? `Synthesized by ${aiStory.model}`
                                            : "Sentinel Private Home Intelligence"}
                                    </span>
                                    <button
                                        type="button"
                                        disabled={refreshAiMut.isPending || aiFetching}
                                        onClick={() => refreshAiMut.mutate()}
                                        title="Regenerate AI Daily Brief"
                                        className="ml-1 inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text-primary)] transition hover:text-[var(--accent)] disabled:opacity-40"
                                    >
                                        <RefreshCw
                                            className={`h-2.5 w-2.5 ${refreshAiMut.isPending || aiFetching ? "animate-spin" : ""}`}
                                        />
                                        Refresh
                                    </button>
                                </div>

                                <div className="space-y-3">
                                    <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[var(--accent)]">
                                        {timeOfDayGreeting()}
                                    </p>
                                    <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-primary)] sm:text-5xl">
                                        {aiLoading
                                            ? "Preparing your day…"
                                            : aiStory?.headline || "Your Home Is Ready"}
                                    </h1>
                                    <p className="max-w-xl text-[16px] leading-relaxed text-[var(--text-secondary)] sm:text-[18px]">
                                        {aiStory?.greeting_note ??
                                            briefing?.summary_line ??
                                            "Pulling live weather, climate, security, and schedule telemetry for your day ahead."}
                                    </p>
                                </div>

                                {/* Quick Pulse Chips */}
                                <div className="flex flex-wrap gap-2 pt-1">
                                    {weather && (
                                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 px-3 py-1.5 text-xs font-semibold">
                                            <CloudSun className="h-3.5 w-3.5 text-[var(--status-info)]" />
                                            {weather.current.temperature}°{weatherLoc.unit}{" "}
                                            {weatherCond.label}
                                        </span>
                                    )}
                                    {avgIndoor !== null && (
                                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 px-3 py-1.5 text-xs font-semibold">
                                            <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            {avgIndoor.toFixed(1)}°F Indoor
                                        </span>
                                    )}
                                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 px-3 py-1.5 text-xs font-semibold">
                                        <Camera className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                        {detections} Overnight Alerts
                                    </span>
                                </div>

                                <div className="flex items-center gap-1.5 pt-2 text-[11.5px] text-[var(--text-muted)]">
                                    <ChevronDown className="h-3.5 w-3.5 animate-bounce" />
                                    <span>Scroll down for your AI Focus Points, or swipe right</span>
                                </div>
                            </section>

                            {/* Deep Dive Below Fold */}
                            <section className="space-y-3 border-t border-[var(--border-subtle)]/60 pt-6">
                                <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                    Key Focus Points Today
                                </h2>
                                <div className="space-y-2.5">
                                    {(aiStory?.focus_points ?? []).map((pt, idx) => (
                                        <div
                                            key={idx}
                                            className="flex items-start gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3.5"
                                        >
                                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] font-mono text-[11px] font-bold text-[var(--accent)]">
                                                {idx + 1}
                                            </span>
                                            <p className="text-[14px] leading-snug text-[var(--text-primary)]">
                                                {pt}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                                {aiStory?.day_prep_tip && (
                                    <div className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/40 p-4">
                                        <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent)]">
                                            Day-Prep Tip
                                        </div>
                                        <p className="mt-1 text-[14px] text-[var(--text-primary)]">
                                            {aiStory.day_prep_tip}
                                        </p>
                                    </div>
                                )}
                            </section>
                        </div>
                    )}

                    {/* SLIDE 1: Weather & Outdoor Outlook */}
                    {slide === 1 && (
                        <div className="space-y-8 py-4">
                            <section className="flex min-h-[60dvh] flex-col justify-center space-y-5">
                                <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[var(--status-info)]">
                                    {weatherLoc.label || "Local Forecast"}
                                </p>
                                {weather ? (
                                    <>
                                        <div className="flex items-baseline gap-4">
                                            <span className="font-mono text-6xl font-extrabold tracking-tight sm:text-7xl">
                                                <RollingNumber
                                                    value={weather.current.temperature}
                                                    suffix={`°${weatherLoc.unit}`}
                                                />
                                            </span>
                                            <span className="text-xl font-semibold text-[var(--text-secondary)]">
                                                {weatherCond.label}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-3 gap-2.5 sm:max-w-md">
                                            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3">
                                                <div className="text-[10.5px] text-[var(--text-muted)]">
                                                    Feels Like
                                                </div>
                                                <div className="mt-0.5 font-mono text-lg font-bold">
                                                    {weather.current.apparentTemperature}°
                                                </div>
                                            </div>
                                            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3">
                                                <div className="flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                                                    <Droplets className="h-3 w-3 text-[var(--status-info)]" />
                                                    Humidity
                                                </div>
                                                <div className="mt-0.5 font-mono text-lg font-bold">
                                                    {weather.current.humidity}%
                                                </div>
                                            </div>
                                            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3">
                                                <div className="flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                                                    <Wind className="h-3 w-3 text-[var(--status-ok)]" />
                                                    Wind
                                                </div>
                                                <div className="mt-0.5 font-mono text-lg font-bold">
                                                    {weather.current.windSpeed} mph
                                                </div>
                                            </div>
                                        </div>
                                    </>
                                ) : (
                                    <p className="text-base text-[var(--text-secondary)]">
                                        Tap the weather pill in the header to set your home city for live
                                        local forecasts.
                                    </p>
                                )}
                            </section>

                            {weather && weather.daily.length > 0 && (
                                <section className="space-y-3 border-t border-[var(--border-subtle)]/60 pt-6">
                                    <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                        Live Doppler Radar
                                    </h2>
                                    <LiveWeatherRadar variant="brief" initialZoom={7} />
                                </section>
                            )}

                            {weather && weather.daily.length > 0 && (
                                <section className="space-y-3 border-t border-[var(--border-subtle)]/60 pt-6">
                                    <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                        5-Day Outlook
                                    </h2>
                                    <div className="divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80">
                                        {weather.daily.slice(0, 5).map((d) => {
                                            const cond = describeWmoCode(d.weatherCode);
                                            const label = new Date(`${d.date}T12:00:00`).toLocaleDateString(
                                                [],
                                                { weekday: "short", month: "short", day: "numeric" },
                                            );
                                            return (
                                                <div
                                                    key={d.date}
                                                    className="flex items-center justify-between px-4 py-3 text-sm"
                                                >
                                                    <span className="font-semibold">{label}</span>
                                                    <span className="text-xs text-[var(--text-muted)]">
                                                        {cond.label}
                                                    </span>
                                                    <span className="font-mono font-bold tabular-nums">
                                                        {d.max}°{" "}
                                                        <span className="font-normal text-[var(--text-muted)]">
                                                            / {d.min}°
                                                        </span>
                                                    </span>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </section>
                            )}
                        </div>
                    )}

                    {/* SLIDE 2: Climate & Comfort */}
                    {slide === 2 && (
                        <div className="space-y-8 py-4">
                            <section className="flex min-h-[60dvh] flex-col justify-center space-y-5">
                                <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[var(--accent)]">
                                    Indoor Comfort &amp; HVAC
                                </p>
                                <div className="flex items-baseline gap-3">
                                    <span className="font-mono text-6xl font-extrabold tracking-tight sm:text-7xl">
                                        {avgIndoor !== null ? (
                                            <RollingNumber value={avgIndoor} decimals={1} suffix="°F" />
                                        ) : (
                                            "—"
                                        )}
                                    </span>
                                    <span className="text-base text-[var(--text-secondary)]">
                                        indoor average
                                    </span>
                                </div>
                                {climateRuntime && (
                                    <div className="flex flex-wrap gap-2">
                                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3 py-1.5 font-mono text-xs font-semibold text-[var(--accent)]">
                                            <Flame className="h-3.5 w-3.5" />
                                            {formatRuntimeMins(climateRuntime.total_heating_minutes)} heating
                                            (24h)
                                        </span>
                                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--status-info-bg)] px-3 py-1.5 font-mono text-xs font-semibold text-[var(--status-info)]">
                                            <Sun className="h-3.5 w-3.5" />
                                            {formatRuntimeMins(climateRuntime.total_cooling_minutes)} cooling
                                            (24h)
                                        </span>
                                    </div>
                                )}
                                <button
                                    type="button"
                                    onClick={() => jumpTo("/climate")}
                                    className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold transition hover:border-[var(--accent)]"
                                >
                                    Open Climate Studio
                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                </button>
                            </section>

                            <section className="space-y-3 border-t border-[var(--border-subtle)]/60 pt-6">
                                <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                    Thermostat Zones
                                </h2>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    {thermostats.map((t) => (
                                        <div
                                            key={t.id}
                                            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-4"
                                        >
                                            <div className="flex items-center justify-between">
                                                <span className="font-semibold">{t.name}</span>
                                                <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] capitalize text-[var(--text-secondary)]">
                                                    {t.hvac_mode}
                                                </span>
                                            </div>
                                            <div className="mt-2 flex items-baseline justify-between font-mono">
                                                <span className="text-3xl font-bold">
                                                    {t.current_temp_f !== null &&
                                                    t.current_temp_f !== undefined
                                                        ? `${t.current_temp_f.toFixed(1)}°`
                                                        : "—"}
                                                </span>
                                                <span className="text-xs text-[var(--text-muted)]">
                                                    {t.humidity !== null && t.humidity !== undefined
                                                        ? `${Math.round(t.humidity)}% RH`
                                                        : ""}
                                                </span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        </div>
                    )}

                    {/* SLIDE 3: Overnight Security & Network Health */}
                    {slide === 3 && (
                        <div className="space-y-8 py-4">
                            <section className="flex min-h-[60dvh] flex-col justify-center space-y-5">
                                <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[var(--status-ok)]">
                                    Overnight Security &amp; Network
                                </p>
                                <h2 className="text-4xl font-extrabold tracking-tight sm:text-5xl">
                                    {detections === 0
                                        ? "Quiet Overnight"
                                        : `${detections} Smart Detection${detections === 1 ? "" : "s"}`}
                                </h2>
                                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3.5">
                                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                            <Shield className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                            Doorbell Rings
                                        </div>
                                        <div className="mt-1 font-mono text-2xl font-bold">
                                            {briefing?.security.doorbell_rings ?? 0}
                                        </div>
                                    </div>
                                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3.5">
                                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                            <Globe className="h-3.5 w-3.5 text-[var(--status-info)]" />
                                            ISP Ping
                                        </div>
                                        <div className="mt-1 font-mono text-2xl font-bold">
                                            {wan?.latest_latency_ms !== null &&
                                            wan?.latest_latency_ms !== undefined
                                                ? `${wan.latest_latency_ms}ms`
                                                : "Healthy"}
                                        </div>
                                    </div>
                                    <div className="col-span-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3.5 sm:col-span-1">
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            ISP Uptime (24h)
                                        </div>
                                        <div className="mt-1 font-mono text-2xl font-bold text-[var(--status-ok)]">
                                            {wan ? `${wan.uptime_pct.toFixed(1)}%` : "100%"}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        onClick={() => jumpTo("/security")}
                                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold transition hover:border-[var(--accent)]"
                                    >
                                        Open Cameras
                                        <ArrowUpRight className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => jumpTo("/network")}
                                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold transition hover:border-[var(--accent)]"
                                    >
                                        Open Network
                                        <ArrowUpRight className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </section>

                            {highlights.length > 0 && (
                                <section className="space-y-3 border-t border-[var(--border-subtle)]/60 pt-6">
                                    <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                        Recent Camera Highlights
                                    </h2>
                                    <div className="divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80">
                                        {highlights.slice(0, 6).map((h) => {
                                            const clipUrl = h.resource_id
                                                ? `/security?camera=${encodeURIComponent(h.resource_id)}&mode=timeline&ts=${h.timestamp_ms}${h.event_id ? `&event=${encodeURIComponent(h.event_id)}` : ""}`
                                                : "/security";
                                            return (
                                                <button
                                                    key={h.id}
                                                    type="button"
                                                    onClick={() => jumpTo(clipUrl)}
                                                    className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm transition hover:bg-[var(--bg-subtle)]/55"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="truncate font-semibold capitalize">
                                                            {h.label} · {h.camera_name}
                                                        </div>
                                                    </div>
                                                    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs text-[var(--text-muted)]">
                                                        {formatClockTime(h.timestamp)}
                                                        <ArrowUpRight className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </section>
                            )}
                        </div>
                    )}

                    {/* SLIDE 4: Today's Schedule & Maintenance */}
                    {slide === 4 && (
                        <div className="space-y-8 py-4">
                            <section className="flex min-h-[55dvh] flex-col justify-center space-y-5">
                                <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[var(--chart-4)]">
                                    Today&apos;s Rhythm
                                </p>
                                <h2 className="text-4xl font-extrabold tracking-tight sm:text-5xl">
                                    {scheduledToday.length} Scheduled Event
                                    {scheduledToday.length === 1 ? "" : "s"}
                                </h2>
                                {aiStory?.evening_outlook && (
                                    <p className="max-w-xl text-[16px] leading-relaxed text-[var(--text-secondary)]">
                                        {aiStory.evening_outlook}
                                    </p>
                                )}
                                <button
                                    type="button"
                                    onClick={() => jumpTo("/automations")}
                                    className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold transition hover:border-[var(--accent)]"
                                >
                                    Open 24-Hour Schedule
                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                </button>
                            </section>

                            <section className="space-y-4 border-t border-[var(--border-subtle)]/60 pt-6">
                                {scheduledToday.length > 0 && (
                                    <div className="space-y-2.5">
                                        <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                            <CalendarClock className="h-3.5 w-3.5 text-[var(--chart-4)]" />
                                            Armed Automations &amp; Routines
                                        </h3>
                                        <div className="divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80">
                                            {scheduledToday.map((s) => (
                                                <div
                                                    key={s.id}
                                                    className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                                                >
                                                    <div className="flex min-w-0 items-center gap-2.5">
                                                        {s.source === "Hatch" ? (
                                                            <Moon className="h-4 w-4 shrink-0 text-[var(--chart-4)]" />
                                                        ) : (
                                                            <Lightbulb className="h-4 w-4 shrink-0 text-[var(--status-warn)]" />
                                                        )}
                                                        <span className="truncate font-semibold">
                                                            {s.title}
                                                        </span>
                                                    </div>
                                                    <span className="shrink-0 font-mono text-xs capitalize text-[var(--text-muted)]">
                                                        {s.time}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {(overdueMaint.length > 0 || upcomingMaint.length > 0) && (
                                    <div className="space-y-2.5">
                                        <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                            <Wrench className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            House Maintenance
                                        </h3>
                                        <div className="space-y-2">
                                            {[...overdueMaint, ...upcomingMaint].slice(0, 5).map((m) => (
                                                <button
                                                    key={m.id}
                                                    type="button"
                                                    onClick={() => jumpTo(`/house/assets/${m.asset_id}`)}
                                                    className="flex w-full cursor-pointer items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-3 text-left text-sm transition hover:border-[var(--accent)]"
                                                >
                                                    <span className="truncate font-semibold">{m.title}</span>
                                                    <span className="shrink-0 font-mono text-xs text-[var(--status-warn)]">
                                                        {m.next_due_at ?? "Due soon"}
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </section>
                        </div>
                    )}

                    {/* SLIDE 5: Top Reader Picks & Launchpad */}
                    {slide === 5 && (
                        <div className="space-y-8 py-4">
                            <section className="flex min-h-[50dvh] flex-col justify-center space-y-5">
                                <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[var(--status-warn)]">
                                    Curated Reader &amp; Next Steps
                                </p>
                                <h2 className="text-4xl font-extrabold tracking-tight sm:text-5xl">
                                    You&apos;re All Set for Today
                                </h2>
                                <p className="max-w-xl text-[15.5px] leading-relaxed text-[var(--text-secondary)]">
                                    {unreadArticles.length > 0
                                        ? `${unreadArticles.length} fresh unread stories waiting in your Reader. You can replay this Daily Brief anytime from the Home briefing bar.`
                                        : "You're caught up on your Reader feeds. You can replay this Daily Brief anytime from the Home briefing bar."}
                                </p>
                                <div className="flex flex-wrap gap-2.5 pt-1">
                                    <button
                                        type="button"
                                        onClick={() => jumpTo("/assistant")}
                                        className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 text-xs font-bold text-[var(--accent-fg)] shadow-sm transition hover:opacity-95"
                                    >
                                        <Bot className="h-4 w-4" />
                                        Ask Sentinel AI
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => goToSlide(0)}
                                        className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs font-semibold transition hover:border-[var(--accent)]"
                                    >
                                        <RotateCcw className="h-3.5 w-3.5" />
                                        Replay Brief
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onClose}
                                        className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-4 py-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                    >
                                        Back to Home
                                    </button>
                                </div>
                            </section>

                            {unreadArticles.length > 0 && (
                                <section className="space-y-3 border-t border-[var(--border-subtle)]/60 pt-6">
                                    <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                                        <Rss className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                        Top Unread Headlines
                                    </h3>
                                    <div className="divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80">
                                        {unreadArticles.slice(0, 6).map((art) => (
                                            <button
                                                key={art.id}
                                                type="button"
                                                onClick={() => jumpTo("/reader")}
                                                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm transition hover:bg-[var(--bg-subtle)]/50"
                                            >
                                                <div className="min-w-0">
                                                    <div className="line-clamp-2 font-semibold text-[var(--text-primary)]">
                                                        {art.title}
                                                    </div>
                                                    {art.author && (
                                                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                                            {art.author}
                                                        </div>
                                                    )}
                                                </div>
                                                <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                            </button>
                                        ))}
                                    </div>
                                </section>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* Bottom Navigation Dock */}
            <footer className="safe-pb relative z-10 shrink-0 border-t border-[var(--border-subtle)]/60 bg-[var(--bg-surface)]/80 px-4 py-3 backdrop-blur-xl sm:px-6">
                <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
                    <button
                        type="button"
                        disabled={slide === 0}
                        onClick={() => goToSlide(slide - 1)}
                        className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 text-xs font-semibold transition hover:border-[var(--border-strong)] disabled:opacity-30"
                    >
                        <ChevronLeft className="h-4 w-4" />
                        Back
                    </button>

                    <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                        {slide + 1} / {TOTAL_SLIDES} · {meta.label}
                    </span>

                    {slide < TOTAL_SLIDES - 1 ? (
                        <button
                            type="button"
                            onClick={() => goToSlide(slide + 1)}
                            className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-fg)] shadow-sm transition hover:opacity-95"
                        >
                            Next
                            <ChevronRight className="h-4 w-4" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={onClose}
                            className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-fg)] shadow-sm transition hover:opacity-95"
                        >
                            Done
                        </button>
                    )}
                </div>
            </footer>
        </div>
    );

    if (typeof document === "undefined") return modalContent;
    return createPortal(modalContent, document.body);
}
