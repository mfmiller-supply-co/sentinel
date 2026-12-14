import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    Activity,
    Award,
    Bell,
    Bookmark,
    Calendar,
    Camera,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Clock,
    Download,
    Flame,
    Lightbulb,
    MoonStar,
    PawPrint,
    RotateCcw,
    Shield,
    Sparkles,
    Thermometer,
    Users,
    Wifi,
    Wrench,
    X,
    Zap,
} from "lucide-react";
import { api, type HouseholdStatsReport } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { HomePulseArt } from "./HomePulseArt";

const TOTAL_SLIDES = 6;

const SLIDE_META = [
    { label: "Cover", accent: "var(--accent)", badge: "Year in Review" },
    { label: "Rhythm", accent: "var(--chart-4)", badge: "Daily Pulse" },
    { label: "Perimeter", accent: "var(--status-ok)", badge: "Cameras & Alerts" },
    { label: "Atmosphere", accent: "var(--chart-1)", badge: "Climate & Lights" },
    { label: "Engine Room", accent: "var(--status-info)", badge: "Network & Power" },
    { label: "Archetype", accent: "var(--status-warn)", badge: "Home Persona" },
] as const;

function fmtNum(n: number): string {
    return new Intl.NumberFormat().format(Math.round(n));
}

function fmtCompact(n: number): string {
    const abs = Math.abs(n);
    if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
    if (abs >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
    return fmtNum(n);
}

function readVar(name: string, fallback: string): string {
    if (typeof window === "undefined") return fallback;
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function downloadWrappedPoster(report: HouseholdStatsReport, householdName: string) {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1350;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const bg = readVar("--bg-canvas", "rgb(29, 32, 33)");
    const surface = readVar("--bg-surface-solid", "rgb(40, 40, 40)");
    const accent = readVar("--accent", "rgb(254, 128, 25)");
    const ok = readVar("--status-ok", "rgb(184, 187, 38)");
    const warn = readVar("--status-warn", "rgb(250, 189, 47)");
    const text = readVar("--text-primary", "rgb(235, 219, 178)");
    const muted = readVar("--text-muted", "rgb(168, 153, 132)");

    const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, bg);
    grad.addColorStop(0.55, surface);
    grad.addColorStop(1, bg);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1080, 1350);

    const drawGlow = (x: number, y: number, r: number, color: string, alpha: number) => {
        ctx.save();
        ctx.globalAlpha = alpha;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, color);
        g.addColorStop(1, "transparent");
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
        ctx.restore();
    };
    drawGlow(880, 240, 440, accent, 0.3);
    drawGlow(180, 1060, 460, ok, 0.2);
    drawGlow(840, 1140, 380, warn, 0.18);

    ctx.fillStyle = accent;
    ctx.font = "700 26px system-ui, -apple-system, sans-serif";
    ctx.fillText(`SENTINEL · ${report.wrapped.year} HOME WRAPPED`, 76, 108);

    ctx.fillStyle = text;
    ctx.font = "800 66px system-ui, -apple-system, sans-serif";
    ctx.fillText(householdName, 76, 188);

    ctx.fillStyle = muted;
    ctx.font = "500 28px system-ui, -apple-system, sans-serif";
    ctx.fillText(`${report.wrapped.days_tracked} active days · 100% local & private`, 76, 236);

    const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    };

    ctx.save();
    roundRect(76, 290, 928, 250, 32);
    ctx.fillStyle = "rgba(0,0,0,0.34)";
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = accent;
    ctx.font = "700 22px system-ui, -apple-system, sans-serif";
    ctx.fillText("YOUR HOME ARCHETYPE", 116, 348);

    ctx.fillStyle = text;
    ctx.font = "800 52px system-ui, -apple-system, sans-serif";
    ctx.fillText(report.wrapped.persona_title, 116, 415);

    ctx.fillStyle = muted;
    ctx.font = "500 26px system-ui, -apple-system, sans-serif";
    const words = report.wrapped.persona_tagline.split(" ");
    let line = "";
    let ly = 466;
    for (const w of words) {
        const next = line ? `${line} ${w}` : w;
        if (ctx.measureText(next).width > 840) {
            ctx.fillText(line, 116, ly);
            line = w;
            ly += 36;
        } else {
            line = next;
        }
    }
    if (line) ctx.fillText(line, 116, ly);

    const tiles = [
        {
            label: "LOCAL SIGNALS",
            value: fmtNum(report.total_events),
            sub: `${fmtNum(report.total_commands)} commands executed`,
            color: accent,
        },
        {
            label: "CAMERA MOMENTS",
            value: fmtNum(report.security.total_motion + report.security.total_smart_detections),
            sub: report.security.top_cameras[0]
                ? `MVP: ${report.security.top_cameras[0].name}`
                : "Perimeter guarded",
            color: warn,
        },
        {
            label: "INDOOR COMFORT",
            value:
                report.climate.avg_temp_f !== null && report.climate.avg_temp_f !== undefined
                    ? `${report.climate.avg_temp_f.toFixed(1)}°F`
                    : "—",
            sub:
                report.climate.avg_humidity_pct !== null && report.climate.avg_humidity_pct !== undefined
                    ? `${Math.round(report.climate.avg_humidity_pct)}% avg humidity`
                    : "Climate synced",
            color: ok,
        },
        {
            label: "SIGNATURE HOUR",
            value: report.wrapped.signature_hour_label,
            sub: `${Math.round(report.wrapped.night_owl_pct)}% late-night pulse`,
            color: accent,
        },
    ];

    tiles.forEach((tile, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const x = 76 + col * 478;
        const y = 584 + row * 240;
        ctx.save();
        roundRect(x, y, 450, 212, 28);
        ctx.fillStyle = "rgba(0,0,0,0.32)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.12)";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = tile.color;
        ctx.font = "700 20px system-ui, -apple-system, sans-serif";
        ctx.fillText(tile.label, x + 32, y + 54);

        ctx.fillStyle = text;
        ctx.font = "800 60px ui-monospace, SFMono-Regular, monospace";
        ctx.fillText(tile.value, x + 32, y + 132);

        ctx.fillStyle = muted;
        ctx.font = "500 23px system-ui, -apple-system, sans-serif";
        ctx.fillText(tile.sub, x + 32, y + 178);
    });

    ctx.fillStyle = muted;
    ctx.font = "700 20px system-ui, -apple-system, sans-serif";
    ctx.fillText("24-HOUR HOME RHYTHM", 76, 1110);

    const maxH = Math.max(1, ...report.hourly_rhythm.map((h) => h.activity));
    report.hourly_rhythm.forEach((h, idx) => {
        const bx = 76 + idx * 38.8;
        const bh = Math.max(12, Math.round((h.activity / maxH) * 105));
        ctx.fillStyle = h.hour === report.wrapped.signature_hour ? accent : ok;
        ctx.globalAlpha = h.hour === report.wrapped.signature_hour ? 1 : 0.65;
        roundRect(bx, 1240 - bh, 26, bh, 8);
        ctx.fill();
    });
    ctx.globalAlpha = 1;

    ctx.fillStyle = muted;
    ctx.font = "600 22px ui-monospace, SFMono-Regular, monospace";
    ctx.fillText("SENTINEL · SELF-HOSTED HOUSEHOLD CONTROL PLANE", 76, 1300);

    const link = document.createElement("a");
    link.download = `sentinel-home-wrapped-${report.wrapped.year}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
    toast.ok(`Saved ${report.wrapped.year} Home Wrapped poster!`);
}

function RankedBarList({
    items,
    accent,
    emptyText = "No activity recorded yet.",
}: {
    items: Array<{ name: string; count: number; share_pct?: number; detail?: string }>;
    accent: string;
    emptyText?: string;
}) {
    if (items.length === 0) {
        return <p className="text-xs text-[var(--text-muted)]">{emptyText}</p>;
    }
    const maxCount = Math.max(1, ...items.map((i) => i.count));
    return (
        <div className="space-y-2.5">
            {items.map((item, idx) => {
                const widthPct = Math.max(6, Math.round((item.count / maxCount) * 100));
                return (
                    <div key={`${item.name}-${idx}`} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                            <div className="flex min-w-0 items-center gap-2">
                                <span className="font-mono text-[10.5px] font-bold text-[var(--text-muted)]">
                                    #{idx + 1}
                                </span>
                                <span className="truncate font-semibold text-[var(--text-primary)]">
                                    {item.name}
                                </span>
                                {item.detail && (
                                    <span className="hidden truncate text-[10.5px] text-[var(--text-muted)] sm:inline">
                                        · {item.detail}
                                    </span>
                                )}
                            </div>
                            <span className="shrink-0 font-mono text-[11.5px] font-bold tabular-nums text-[var(--text-primary)]">
                                {fmtCompact(item.count)}
                                {typeof item.share_pct === "number" && item.share_pct > 0
                                    ? ` (${Math.round(item.share_pct)}%)`
                                    : ""}
                            </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                                className="h-full rounded-full transition-all duration-500"
                                style={{
                                    width: `${widthPct}%`,
                                    backgroundColor: accent,
                                    opacity: idx === 0 ? 1 : Math.max(0.45, 0.85 - idx * 0.12),
                                }}
                            />
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

function MiniMetricTile({
    label,
    value,
    sub,
    icon: Icon,
    accent,
}: {
    label: string;
    value: string;
    sub?: string;
    icon?: typeof Activity;
    accent?: string;
}) {
    return (
        <div className="min-w-0 rounded-2xl border border-white/10 bg-black/25 p-3">
            <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {Icon && <Icon className="h-3 w-3 shrink-0" style={accent ? { color: accent } : undefined} />}
                <span className="truncate">{label}</span>
            </div>
            <div className="mt-1 truncate font-mono text-lg font-extrabold tabular-nums text-[var(--text-primary)]">
                {value}
            </div>
            {sub && <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">{sub}</div>}
        </div>
    );
}

export function HomeWrappedModal({
    open,
    onClose,
    initialYear,
    householdName = "Sentinel Home",
}: {
    open: boolean;
    onClose: () => void;
    initialYear?: number;
    householdName?: string;
}) {
    const [currentYear] = useState(() => new Date().getFullYear());
    const [year, setYear] = useState<number>(initialYear ?? currentYear);
    const [slide, setSlide] = useState(0);
    const [scrolledDown, setScrolledDown] = useState(false);
    const [selectedHour, setSelectedHour] = useState<number | null>(null);
    const [swipeX, setSwipeX] = useState(0);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const deepDiveRef = useRef<HTMLDivElement | null>(null);
    const swipeStartRef = useRef<{ x: number; y: number; active: boolean } | null>(null);

    useEffect(() => {
        if (!open || typeof window === "undefined") return;
        try {
            const key = `sentinel.wrapped.opened.${currentYear}`;
            if (window.localStorage.getItem(key) !== "1") {
                window.localStorage.setItem(key, "1");
                window.dispatchEvent(new Event("sentinel:wrapped-opened"));
            }
        } catch {
            // ignore storage errors
        }
    }, [open, currentYear]);

    const { data: report, isLoading } = useQuery({
        queryKey: ["stats-wrapped", year],
        queryFn: () => api.getStatsWrapped(year),
        enabled: open,
        staleTime: 60_000,
    });

    const goToSlide = useCallback((nextIdx: number) => {
        hapticTap("light");
        setSlide(nextIdx);
        setScrolledDown(false);
        setSelectedHour(null);
        if (stageRef.current) {
            stageRef.current.scrollTo({ top: 0, behavior: "instant" });
        }
    }, []);

    const nextSlide = useCallback(() => {
        goToSlide(slide + 1 < TOTAL_SLIDES ? slide + 1 : 0);
    }, [goToSlide, slide]);

    const prevSlide = useCallback(() => {
        goToSlide(slide > 0 ? slide - 1 : TOTAL_SLIDES - 1);
    }, [goToSlide, slide]);

    const scrollToDeepDive = useCallback(() => {
        hapticTap("light");
        deepDiveRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, []);

    const scrollToTop = useCallback(() => {
        hapticTap("light");
        stageRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }, []);

    // Manual keyboard navigation (zero auto-advance)
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                onClose();
            } else if (e.key === "ArrowRight") {
                nextSlide();
            } else if (e.key === "ArrowLeft") {
                prevSlide();
            } else if (e.key === "ArrowDown") {
                e.preventDefault();
                scrollToDeepDive();
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                scrollToTop();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose, nextSlide, prevSlide, scrollToDeepDive, scrollToTop]);

    const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
        const touch = e.touches[0];
        if (!touch) return;
        swipeStartRef.current = {
            x: touch.clientX,
            y: touch.clientY,
            active: true,
        };
        setSwipeX(0);
    }, []);

    const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
        const start = swipeStartRef.current;
        const touch = e.touches[0];
        if (!start || !start.active || !touch) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;

        // Only track horizontal swipes so native vertical touch scrolling stays 100% unobstructed
        if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            setSwipeX(Math.max(-130, Math.min(130, dx)));
        } else if (Math.abs(dy) > 12) {
            start.active = false;
            setSwipeX(0);
        }
    }, []);

    const handleTouchEnd = useCallback(
        (e: React.TouchEvent<HTMLDivElement>) => {
            const start = swipeStartRef.current;
            swipeStartRef.current = null;
            const touch = e.changedTouches[0];
            setSwipeX(0);
            if (!start || !start.active || !touch) return;

            const dx = touch.clientX - start.x;
            const dy = touch.clientY - start.y;

            if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.35) {
                if (dx < 0) nextSlide();
                else prevSlide();
            }
        },
        [nextSlide, prevSlide],
    );

    if (!open) return null;

    const slideMeta = SLIDE_META[slide] ?? SLIDE_META[0];
    const hourlyValues = report?.hourly_rhythm.map((h) => h.activity) ?? [];
    const maxHourActivity = Math.max(1, ...hourlyValues);
    const availableYears = report?.available_years ?? [currentYear];
    const totalCameraMoments = report
        ? report.security.total_motion + report.security.total_smart_detections
        : 0;
    const totalLightingActivity = report ? report.lighting.light_events + report.lighting.light_commands : 0;

    const inspectedHour =
        report && selectedHour !== null
            ? (report.hourly_rhythm.find((h) => h.hour === selectedHour) ?? null)
            : (report?.hourly_rhythm.find((h) => h.hour === report.wrapped.signature_hour) ?? null);

    const topHours = report
        ? [...report.hourly_rhythm]
              .sort((a, b) => b.activity - a.activity)
              .slice(0, 5)
              .map((h) => ({
                  name: h.label,
                  count: h.activity,
                  detail: `${fmtCompact(h.detections)} det · ${fmtCompact(h.commands)} cmd`,
              }))
        : [];

    const totalHvacSamples = report
        ? Math.max(
              1,
              report.climate.hvac_heating_samples +
                  report.climate.hvac_cooling_samples +
                  report.climate.hvac_idle_samples,
          )
        : 1;
    const heatPct = report ? Math.round((report.climate.hvac_heating_samples / totalHvacSamples) * 100) : 0;
    const coolPct = report ? Math.round((report.climate.hvac_cooling_samples / totalHvacSamples) * 100) : 0;
    const idlePct = Math.max(0, 100 - heatPct - coolPct);

    const renderDeepStats = (r: HouseholdStatsReport) => {
        switch (slide) {
            case 0:
                return (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                            <MiniMetricTile
                                label="Commands"
                                value={fmtCompact(r.total_commands)}
                                sub="Executed locally"
                                icon={Zap}
                                accent={slideMeta.accent}
                            />
                            <MiniMetricTile
                                label="Healthy Gear"
                                value={`${r.healthy_resources}/${r.tracked_resources}`}
                                sub="Online ratio"
                                icon={Shield}
                                accent="var(--status-ok)"
                            />
                            <MiniMetricTile
                                label="Automations"
                                value={fmtCompact(r.automation_runs)}
                                sub="Silent runs"
                                icon={Sparkles}
                                accent="var(--status-warn)"
                            />
                            <MiniMetricTile
                                label="Maintenance"
                                value={fmtCompact(r.maintenance_logged)}
                                sub="House logs"
                                icon={Wrench}
                                accent="var(--status-info)"
                            />
                        </div>

                        {r.busiest_day && (
                            <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-black/25 px-4 py-3">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <Calendar
                                        className="h-4 w-4 shrink-0"
                                        style={{ color: slideMeta.accent }}
                                    />
                                    <div className="min-w-0">
                                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            Busiest Day of {year}
                                        </div>
                                        <div className="truncate text-sm font-bold text-[var(--text-primary)]">
                                            {r.busiest_day.label}
                                        </div>
                                    </div>
                                </div>
                                <span className="shrink-0 font-mono text-sm font-bold text-[var(--text-primary)]">
                                    {fmtCompact(r.busiest_day.value)} {r.busiest_day.unit}
                                </span>
                            </div>
                        )}

                        {r.wrapped.highlights.length > 0 && (
                            <div className="space-y-2">
                                <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Year Highlights
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                    {r.wrapped.highlights.slice(0, 4).map((hl) => (
                                        <div
                                            key={hl.id}
                                            className="rounded-2xl border border-white/10 bg-black/25 p-3"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                                                    {hl.headline}
                                                </span>
                                                <span
                                                    className="font-mono text-xs font-extrabold"
                                                    style={{ color: slideMeta.accent }}
                                                >
                                                    {hl.stat_value}
                                                </span>
                                            </div>
                                            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                                                {hl.detail}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                );

            case 1: {
                const morning = r.hourly_rhythm
                    .filter((h) => h.hour >= 5 && h.hour <= 11)
                    .reduce((s, h) => s + h.activity, 0);
                const afternoon = r.hourly_rhythm
                    .filter((h) => h.hour >= 12 && h.hour <= 17)
                    .reduce((s, h) => s + h.activity, 0);
                const evening = r.hourly_rhythm
                    .filter((h) => h.hour >= 18 && h.hour <= 21)
                    .reduce((s, h) => s + h.activity, 0);
                const lateNight = r.hourly_rhythm
                    .filter((h) => h.hour >= 22 || h.hour <= 4)
                    .reduce((s, h) => s + h.activity, 0);
                const sumAll = Math.max(1, morning + afternoon + evening + lateNight);

                return (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                            <MiniMetricTile
                                label="Morning"
                                value={`${Math.round((morning / sumAll) * 100)}%`}
                                sub="5 AM – 11 AM"
                                icon={Clock}
                                accent="var(--status-warn)"
                            />
                            <MiniMetricTile
                                label="Afternoon"
                                value={`${Math.round((afternoon / sumAll) * 100)}%`}
                                sub="12 PM – 5 PM"
                                icon={Activity}
                                accent="var(--status-info)"
                            />
                            <MiniMetricTile
                                label="Evening"
                                value={`${Math.round((evening / sumAll) * 100)}%`}
                                sub="6 PM – 9 PM"
                                icon={Flame}
                                accent="var(--accent)"
                            />
                            <MiniMetricTile
                                label="Late Night"
                                value={`${Math.round((lateNight / sumAll) * 100)}%`}
                                sub="10 PM – 4 AM"
                                icon={MoonStar}
                                accent="var(--chart-4)"
                            />
                        </div>

                        <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                            <div className="mb-3 text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Top 5 Most Active Hours
                            </div>
                            <RankedBarList items={topHours} accent={slideMeta.accent} />
                        </div>
                    </div>
                );
            }

            case 2:
                return (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                            <MiniMetricTile
                                label="Doorbell Rings"
                                value={fmtCompact(r.security.doorbell_rings)}
                                sub="Front visitors"
                                icon={Bell}
                                accent="var(--status-warn)"
                            />
                            <MiniMetricTile
                                label="Animals"
                                value={fmtCompact(r.security.animal)}
                                sub="Wildlife & pets"
                                icon={PawPrint}
                                accent="var(--status-ok)"
                            />
                            <MiniMetricTile
                                label="Bookmarks"
                                value={fmtCompact(r.security.camera_bookmarks)}
                                sub="Saved clips"
                                icon={Bookmark}
                                accent="var(--status-info)"
                            />
                            <MiniMetricTile
                                label="Smart AI Total"
                                value={fmtCompact(r.security.total_smart_detections)}
                                sub="On-device NVR"
                                icon={Shield}
                                accent={slideMeta.accent}
                            />
                        </div>

                        <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                            <div className="mb-3 text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Camera Activity Leaderboard
                            </div>
                            <RankedBarList
                                items={r.security.top_cameras.slice(0, 6)}
                                accent={slideMeta.accent}
                                emptyText="No camera events logged in this period."
                            />
                        </div>
                    </div>
                );

            case 3:
                return (
                    <div className="space-y-4">
                        <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                            <div className="flex items-center justify-between text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                <span>HVAC Duty Cycle</span>
                                <span className="font-mono text-[var(--text-secondary)]">
                                    {Math.round(r.climate.hvac_active_pct)}% active
                                </span>
                            </div>
                            <div className="mt-2.5 flex h-3 w-full overflow-hidden rounded-full bg-white/10">
                                {heatPct > 0 && (
                                    <div
                                        style={{ width: `${heatPct}%` }}
                                        className="h-full bg-orange-500"
                                        title={`Heating: ${heatPct}%`}
                                    />
                                )}
                                {coolPct > 0 && (
                                    <div
                                        style={{ width: `${coolPct}%` }}
                                        className="h-full bg-sky-400"
                                        title={`Cooling: ${coolPct}%`}
                                    />
                                )}
                                {idlePct > 0 && (
                                    <div
                                        style={{ width: `${idlePct}%` }}
                                        className="h-full bg-white/15"
                                        title={`Idle: ${idlePct}%`}
                                    />
                                )}
                            </div>
                            <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-[var(--text-secondary)]">
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-orange-500" />
                                    Heat {heatPct}%
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-sky-400" />
                                    Cool {coolPct}%
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-white/25" />
                                    Idle {idlePct}%
                                </span>
                                {r.climate.avg_target_temp_f !== null &&
                                    r.climate.avg_target_temp_f !== undefined && (
                                        <span className="ml-auto font-mono text-[var(--text-muted)]">
                                            Avg Target {r.climate.avg_target_temp_f.toFixed(1)}°F
                                        </span>
                                    )}
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                            <MiniMetricTile
                                label="Toggles"
                                value={fmtCompact(r.lighting.switch_toggles)}
                                icon={Lightbulb}
                                accent="var(--status-warn)"
                            />
                            <MiniMetricTile
                                label="Dimmers"
                                value={fmtCompact(r.lighting.brightness_changes)}
                                icon={Sparkles}
                                accent="var(--accent)"
                            />
                            <MiniMetricTile
                                label="Color Shifts"
                                value={fmtCompact(r.lighting.color_changes)}
                                icon={Flame}
                                accent="var(--status-err)"
                            />
                            <MiniMetricTile
                                label="Scenes"
                                value={fmtCompact(r.lighting.scene_activations)}
                                icon={Sparkles}
                                accent="var(--chart-4)"
                            />
                        </div>

                        {(r.warmest_day || r.coolest_day) && (
                            <div className="grid gap-2.5 sm:grid-cols-2">
                                {r.warmest_day && (
                                    <MiniMetricTile
                                        label="Warmest Day Inside"
                                        value={`${r.warmest_day.value.toFixed(1)}°F`}
                                        sub={r.warmest_day.label}
                                        icon={Flame}
                                        accent="var(--accent)"
                                    />
                                )}
                                {r.coolest_day && (
                                    <MiniMetricTile
                                        label="Coolest Day Inside"
                                        value={`${r.coolest_day.value.toFixed(1)}°F`}
                                        sub={r.coolest_day.label}
                                        icon={Thermometer}
                                        accent="var(--status-info)"
                                    />
                                )}
                            </div>
                        )}

                        {r.lighting.top_lights.length > 0 && (
                            <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                                <div className="mb-3 text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Most Controlled Lights &amp; Rooms
                                </div>
                                <RankedBarList
                                    items={r.lighting.top_lights.slice(0, 5)}
                                    accent={slideMeta.accent}
                                />
                            </div>
                        )}
                    </div>
                );

            case 4:
                return (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                            <MiniMetricTile
                                label="Peak PoE Draw"
                                value={
                                    r.network.peak_poe_watts !== null &&
                                    r.network.peak_poe_watts !== undefined
                                        ? `${r.network.peak_poe_watts.toFixed(1)}W`
                                        : "—"
                                }
                                sub={r.peak_power_day?.label}
                                icon={Zap}
                                accent="var(--status-info)"
                            />
                            <MiniMetricTile
                                label="Guest Passes"
                                value={fmtCompact(r.network.guest_passes_issued)}
                                sub="Portal invites"
                                icon={Users}
                                accent="var(--chart-3)"
                            />
                            <MiniMetricTile
                                label="Network Events"
                                value={fmtCompact(r.network.network_events)}
                                sub="Network telemetry"
                                icon={Wifi}
                                accent="var(--status-ok)"
                            />
                        </div>

                        {r.top_actors.length > 0 && (
                            <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                                <div className="mb-3 text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Household Commanders
                                </div>
                                <RankedBarList items={r.top_actors.slice(0, 5)} accent={slideMeta.accent} />
                            </div>
                        )}

                        {r.top_commands.length > 0 && (
                            <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                                <div className="mb-3 text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Top Actions Executed
                                </div>
                                <RankedBarList items={r.top_commands.slice(0, 5)} accent="var(--chart-3)" />
                            </div>
                        )}

                        {r.top_automations.length > 0 && (
                            <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                                <div className="mb-3 text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    Most Active Automations
                                </div>
                                <RankedBarList
                                    items={r.top_automations.slice(0, 5)}
                                    accent="var(--status-ok)"
                                />
                            </div>
                        )}
                    </div>
                );

            default:
                return (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                            <MiniMetricTile
                                label="Total Signals"
                                value={fmtCompact(r.total_events)}
                                icon={Activity}
                                accent="var(--status-warn)"
                            />
                            <MiniMetricTile
                                label="Camera Moments"
                                value={fmtCompact(totalCameraMoments)}
                                icon={Camera}
                                accent="var(--status-ok)"
                            />
                            <MiniMetricTile
                                label="Lighting Shifts"
                                value={fmtCompact(totalLightingActivity)}
                                icon={Lightbulb}
                                accent="var(--accent)"
                            />
                            <MiniMetricTile
                                label="Commands"
                                value={fmtCompact(r.total_commands)}
                                icon={Zap}
                                accent="var(--status-info)"
                            />
                            <MiniMetricTile
                                label="Automations"
                                value={fmtCompact(r.automation_runs)}
                                icon={Sparkles}
                                accent="var(--chart-4)"
                            />
                            <MiniMetricTile
                                label="Active Days"
                                value={fmtCompact(r.wrapped.days_tracked)}
                                icon={Calendar}
                                accent="var(--chart-6)"
                            />
                        </div>

                        {r.wrapped.highlights.length > 0 && (
                            <div className="space-y-2">
                                <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                    All {year} Highlights
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                    {r.wrapped.highlights.map((hl) => (
                                        <div
                                            key={hl.id}
                                            className="rounded-2xl border border-white/10 bg-black/25 p-3 text-left"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-xs font-semibold text-[var(--text-primary)]">
                                                    {hl.headline}
                                                </span>
                                                <span className="font-mono text-xs font-extrabold text-[var(--accent)]">
                                                    {hl.stat_value}
                                                </span>
                                            </div>
                                            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                                                {hl.detail}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                );
        }
    };

    return (
        <div
            data-theme="dark"
            className="fixed inset-0 z-[92] flex flex-col overflow-hidden bg-[var(--bg-terminal)] text-[var(--text-primary)]"
        >
            {/* Full-Bleed Per-Slide Aurora Mesh & Bokeh */}
            <div className="pointer-events-none absolute inset-0">
                <HomePulseArt
                    mode="wrapped"
                    slideIndex={slide}
                    hourlyActivity={hourlyValues}
                    peakHour={report?.wrapped.signature_hour ?? 19}
                    energyLevel={0.85}
                />
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_38%,transparent_8%,rgba(10,11,14,0.72)_88%)]" />
            </div>

            {/* Top Progress Segments & Header (No Autoplay) */}
            <div className="relative z-20 mx-auto w-full max-w-3xl px-4 pt-[max(1rem,env(safe-area-inset-top))]">
                <div className="mb-3 grid grid-cols-6 gap-1.5">
                    {SLIDE_META.map((m, idx) => (
                        <button
                            key={m.label}
                            type="button"
                            onClick={() => goToSlide(idx)}
                            aria-label={`Jump to ${m.label}`}
                            className="h-1.5 cursor-pointer overflow-hidden rounded-full bg-white/15 transition hover:bg-white/25"
                        >
                            <div
                                className="h-full rounded-full transition-all duration-300"
                                style={{
                                    width: idx <= slide ? "100%" : "0%",
                                    backgroundColor:
                                        idx === slide ? slideMeta.accent : "rgba(255,255,255,0.55)",
                                    boxShadow: idx === slide ? `0 0 12px ${slideMeta.accent}` : undefined,
                                }}
                            />
                        </button>
                    ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/75 px-3.5 py-1.5 text-xs font-semibold">
                        <span
                            className="h-2 w-2 rounded-full"
                            style={{
                                backgroundColor: slideMeta.accent,
                                boxShadow: `0 0 8px ${slideMeta.accent}`,
                            }}
                        />
                        <span>{year} Wrapped</span>
                        <span className="text-white/35">·</span>
                        <span className="text-[var(--text-secondary)]">{slideMeta.badge}</span>
                        {availableYears.length > 1 && (
                            <select
                                value={year}
                                onChange={(e) => {
                                    setYear(Number(e.target.value));
                                    goToSlide(0);
                                }}
                                aria-label="Select Wrapped year"
                                className="ml-1 cursor-pointer rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-white focus:outline-none"
                            >
                                {availableYears.map((y) => (
                                    <option key={y} value={y} className="bg-neutral-900">
                                        {y}
                                    </option>
                                ))}
                            </select>
                        )}
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close Home Wrapped"
                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/75 text-white/90 transition hover:border-white/40 hover:bg-black/90"
                    >
                        <X className="h-4.5 w-4.5" />
                    </button>
                </div>
            </div>

            {/* Center Story Stage: Native Vertical Scroll for Extra Stats, Horizontal Swipe for Pages */}
            <div
                ref={stageRef}
                onScroll={(e) => {
                    const top = e.currentTarget.scrollTop;
                    setScrolledDown(top > 60);
                }}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onTouchCancel={() => {
                    swipeStartRef.current = null;
                    setSwipeX(0);
                }}
                className="relative z-10 min-h-0 flex-1 overflow-y-auto overscroll-y-contain scroll-smooth px-3.5 py-3 sm:px-5 sm:py-5"
                style={{ WebkitOverflowScrolling: "touch" }}
            >
                {isLoading || !report ? (
                    <div className="flex min-h-full items-center justify-center">
                        <div className="flex items-center gap-3 rounded-2xl border border-white/15 bg-black/75 px-6 py-4 text-sm font-medium">
                            <Sparkles className="h-4 w-4 animate-spin text-[var(--accent)]" />
                            <span>Assembling your {year} Home Wrapped…</span>
                        </div>
                    </div>
                ) : (
                    <div
                        key={slide}
                        className="mx-auto w-full max-w-2xl pb-6"
                        style={{
                            transform: swipeX !== 0 ? `translate3d(${swipeX * 0.42}px, 0, 0)` : undefined,
                            transition:
                                swipeX === 0 ? "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)" : "none",
                        }}
                    >
                        {/* ── First Fold: Main Editorial Hero Card (Centered in Viewport) ── */}
                        <div className="flex min-h-[calc(100dvh-11.5rem)] flex-col justify-center gap-4 py-2">
                            <div
                                className="sentinel-modal-in relative overflow-hidden rounded-[28px] border border-white/15 bg-black/75 p-6 shadow-2xl sm:p-9"
                                style={{
                                    boxShadow: `0 24px 64px -18px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.12)`,
                                }}
                            >
                                {/* Subtle top luminous accent bar */}
                                <div
                                    className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
                                    style={{
                                        background: `linear-gradient(90deg, transparent 5%, ${slideMeta.accent} 50%, transparent 95%)`,
                                    }}
                                />

                                {/* Slide 0: Cover */}
                                {slide === 0 && (
                                    <div className="space-y-6 text-center">
                                        <div
                                            className="mx-auto inline-flex items-center gap-2 rounded-full border px-3.5 py-1 text-[11px] font-bold tracking-[0.14em] uppercase"
                                            style={{
                                                borderColor: `color-mix(in srgb, ${slideMeta.accent} 40%, transparent)`,
                                                backgroundColor: `color-mix(in srgb, ${slideMeta.accent} 14%, transparent)`,
                                                color: slideMeta.accent,
                                            }}
                                        >
                                            <Sparkles className="h-3.5 w-3.5" />
                                            {report.wrapped.is_december
                                                ? `December ${year} Edition`
                                                : `${year} Edition`}
                                        </div>

                                        <div className="space-y-2.5">
                                            <div
                                                className="font-mono text-6xl font-black tracking-tighter sm:text-8xl"
                                                style={{
                                                    background: `linear-gradient(135deg, var(--text-primary) 15%, ${slideMeta.accent} 85%)`,
                                                    WebkitBackgroundClip: "text",
                                                    WebkitTextFillColor: "transparent",
                                                }}
                                            >
                                                {year}
                                            </div>
                                            <h1 className="break-words text-2xl font-extrabold tracking-tight text-white sm:text-4xl">
                                                {householdName}
                                            </h1>
                                            <p className="mx-auto max-w-md text-xs leading-relaxed text-white/65 sm:text-sm">
                                                Every light dimmed, every camera alert, every degree of
                                                comfort — captured 100% locally on your own hardware.
                                            </p>
                                        </div>

                                        <div className="grid grid-cols-3 gap-2.5 pt-1">
                                            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
                                                <div
                                                    className="truncate font-mono text-xl font-black tabular-nums sm:text-3xl"
                                                    style={{ color: slideMeta.accent }}
                                                >
                                                    {fmtCompact(report.total_events)}
                                                </div>
                                                <div className="mt-0.5 text-[10.5px] font-medium text-white/55">
                                                    Signals
                                                </div>
                                            </div>
                                            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
                                                <div className="truncate font-mono text-xl font-black tabular-nums text-[var(--status-ok)] sm:text-3xl">
                                                    {fmtCompact(report.wrapped.days_tracked)}
                                                </div>
                                                <div className="mt-0.5 text-[10.5px] font-medium text-white/55">
                                                    Active Days
                                                </div>
                                            </div>
                                            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
                                                <div className="truncate font-mono text-xl font-black tabular-nums text-[var(--status-warn)] sm:text-3xl">
                                                    {fmtCompact(report.tracked_resources)}
                                                </div>
                                                <div className="mt-0.5 text-[10.5px] font-medium text-white/55">
                                                    Devices
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Slide 1: Daily Rhythm */}
                                {slide === 1 && (
                                    <div className="space-y-5">
                                        <div className="flex flex-wrap items-end justify-between gap-3">
                                            <div>
                                                <div
                                                    className="flex items-center gap-1.5 text-[11px] font-bold tracking-[0.14em] uppercase"
                                                    style={{ color: slideMeta.accent }}
                                                >
                                                    <Activity className="h-3.5 w-3.5" />
                                                    Signature Peak Hour
                                                </div>
                                                <div className="mt-1 font-mono text-4xl font-black tracking-tight text-white sm:text-6xl">
                                                    {report.wrapped.signature_hour_label}
                                                </div>
                                            </div>
                                            <div className="rounded-2xl border border-white/12 bg-white/[0.05] px-4 py-2.5 text-right">
                                                <div className="flex items-center justify-end gap-1.5 text-[11px] font-semibold text-[var(--chart-4)]">
                                                    <MoonStar className="h-3.5 w-3.5" />
                                                    Night Owl
                                                </div>
                                                <div className="font-mono text-2xl font-black text-white">
                                                    {Math.round(report.wrapped.night_owl_pct)}%
                                                </div>
                                            </div>
                                        </div>

                                        {/* Interactive 24-Hour Bar Wave */}
                                        <div className="space-y-2 rounded-2xl border border-white/10 bg-black/30 p-3.5">
                                            {inspectedHour && (
                                                <div className="flex items-center justify-between text-xs">
                                                    <span className="font-semibold text-white">
                                                        {inspectedHour.label}
                                                        {inspectedHour.hour === report.wrapped.signature_hour
                                                            ? " · Peak"
                                                            : ""}
                                                    </span>
                                                    <span className="font-mono text-[11.5px] text-white/70">
                                                        {fmtNum(inspectedHour.activity)} events ·{" "}
                                                        {fmtNum(inspectedHour.commands)} cmds
                                                    </span>
                                                </div>
                                            )}
                                            <div className="flex h-36 items-end gap-1 pt-2 sm:h-40">
                                                {report.hourly_rhythm.map((h) => {
                                                    const pct = Math.max(
                                                        10,
                                                        Math.round((h.activity / maxHourActivity) * 100),
                                                    );
                                                    const isPeak = h.hour === report.wrapped.signature_hour;
                                                    const isSel = selectedHour === h.hour;
                                                    return (
                                                        <button
                                                            key={h.hour}
                                                            type="button"
                                                            onClick={() => setSelectedHour(h.hour)}
                                                            onMouseEnter={() => setSelectedHour(h.hour)}
                                                            aria-label={`${h.label}: ${h.activity} events`}
                                                            className="flex h-full flex-1 cursor-pointer flex-col justify-end focus:outline-none"
                                                        >
                                                            <div
                                                                style={{
                                                                    height: `${pct}%`,
                                                                    background: isPeak
                                                                        ? "linear-gradient(180deg, var(--chart-4) 0%, var(--accent) 100%)"
                                                                        : isSel
                                                                          ? "linear-gradient(180deg, var(--status-info) 0%, var(--chart-3) 100%)"
                                                                          : h.hour >= 22 || h.hour <= 4
                                                                            ? "color-mix(in srgb, var(--chart-4) 55%, transparent)"
                                                                            : "color-mix(in srgb, var(--status-info) 55%, transparent)",
                                                                    boxShadow:
                                                                        isPeak || isSel
                                                                            ? "0 0 14px color-mix(in srgb, var(--chart-4) 60%, transparent)"
                                                                            : undefined,
                                                                }}
                                                                className="w-full rounded-t-md transition-all duration-200"
                                                            />
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            <div className="flex justify-between font-mono text-[10px] text-white/45">
                                                <span>12 AM</span>
                                                <span>6 AM</span>
                                                <span>12 PM</span>
                                                <span>6 PM</span>
                                                <span>11 PM</span>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Slide 2: Perimeter & Cameras */}
                                {slide === 2 && (
                                    <div className="space-y-5">
                                        <div>
                                            <div
                                                className="flex items-center gap-1.5 text-[11px] font-bold tracking-[0.14em] uppercase"
                                                style={{ color: slideMeta.accent }}
                                            >
                                                <Shield className="h-3.5 w-3.5" />
                                                Perimeter &amp; Cameras
                                            </div>
                                            <div className="mt-1 font-mono text-4xl font-black tracking-tight tabular-nums text-white sm:text-6xl">
                                                {fmtNum(totalCameraMoments)}
                                            </div>
                                            <p className="mt-1 text-xs text-white/65 sm:text-sm">
                                                camera moments captured privately with zero cloud
                                                subscriptions.
                                            </p>
                                        </div>

                                        {report.security.top_cameras[0] && (
                                            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] px-4 py-3.5">
                                                <div className="flex min-w-0 items-center gap-3">
                                                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--status-ok)]/20 text-[var(--status-ok)]">
                                                        <Camera className="h-5 w-5" />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--status-ok)]">
                                                            MVP Camera
                                                        </div>
                                                        <div className="truncate text-base font-bold text-white">
                                                            {report.security.top_cameras[0].name}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="shrink-0 font-mono text-xl font-black tabular-nums text-[var(--status-ok)]">
                                                    {fmtCompact(report.security.top_cameras[0].count)}
                                                </div>
                                            </div>
                                        )}

                                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                            {[
                                                { label: "Motion", val: report.security.total_motion },
                                                { label: "People", val: report.security.person },
                                                { label: "Vehicles", val: report.security.vehicle },
                                                { label: "Packages", val: report.security.package },
                                            ].map((item) => (
                                                <div
                                                    key={item.label}
                                                    className="rounded-2xl border border-white/10 bg-white/[0.04] p-3 text-center"
                                                >
                                                    <div className="font-mono text-xl font-black tabular-nums text-white">
                                                        {fmtCompact(item.val)}
                                                    </div>
                                                    <div className="mt-0.5 text-[11px] text-white/55">
                                                        {item.label}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* Slide 3: Climate & Lighting Atmosphere */}
                                {slide === 3 && (
                                    <div className="space-y-5">
                                        <div
                                            className="flex items-center gap-1.5 text-[11px] font-bold tracking-[0.14em] uppercase"
                                            style={{ color: slideMeta.accent }}
                                        >
                                            <Thermometer className="h-3.5 w-3.5" />
                                            Comfort &amp; Lighting Mood
                                        </div>

                                        <div className="grid gap-3.5 sm:grid-cols-2">
                                            <div className="space-y-2 rounded-2xl border border-[var(--accent)]/30 bg-gradient-to-br from-[var(--accent)]/15 to-transparent p-5">
                                                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                                                    <Flame className="h-3.5 w-3.5" />
                                                    Average Indoor Temp
                                                </div>
                                                <div className="font-mono text-4xl font-black tabular-nums text-white sm:text-5xl">
                                                    {report.climate.avg_temp_f !== null &&
                                                    report.climate.avg_temp_f !== undefined
                                                        ? `${report.climate.avg_temp_f.toFixed(1)}°`
                                                        : "—"}
                                                </div>
                                                <div className="text-xs leading-relaxed text-white/65">
                                                    {report.climate.min_temp_f !== null &&
                                                    report.climate.min_temp_f !== undefined &&
                                                    report.climate.max_temp_f !== null &&
                                                    report.climate.max_temp_f !== undefined
                                                        ? `${report.climate.min_temp_f.toFixed(1)}°F – ${report.climate.max_temp_f.toFixed(1)}°F range`
                                                        : "Steady indoor comfort"}
                                                    {report.climate.avg_humidity_pct !== null &&
                                                    report.climate.avg_humidity_pct !== undefined
                                                        ? ` · ${Math.round(report.climate.avg_humidity_pct)}% RH`
                                                        : ""}
                                                </div>
                                            </div>

                                            <div className="space-y-2 rounded-2xl border border-[var(--status-warn)]/30 bg-gradient-to-br from-[var(--status-warn)]/15 to-transparent p-5">
                                                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-warn)]">
                                                    <Lightbulb className="h-3.5 w-3.5" />
                                                    Lighting Shifts
                                                </div>
                                                <div className="font-mono text-4xl font-black tabular-nums text-white sm:text-5xl">
                                                    {fmtCompact(totalLightingActivity)}
                                                </div>
                                                <div className="text-xs leading-relaxed text-white/65">
                                                    {report.lighting.switch_toggles} toggles ·{" "}
                                                    {report.lighting.brightness_changes} dimmers
                                                    {report.lighting.top_lights[0]
                                                        ? ` · Top: ${report.lighting.top_lights[0].name}`
                                                        : ""}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Slide 4: Engine Room */}
                                {slide === 4 && (
                                    <div className="space-y-5">
                                        <div
                                            className="flex items-center gap-1.5 text-[11px] font-bold tracking-[0.14em] uppercase"
                                            style={{ color: slideMeta.accent }}
                                        >
                                            <Zap className="h-3.5 w-3.5" />
                                            The Engine Room
                                        </div>

                                        <div className="grid grid-cols-3 gap-2.5">
                                            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
                                                <div className="text-[10.5px] font-semibold text-white/55">
                                                    Avg Rack PoE
                                                </div>
                                                <div className="mt-1 font-mono text-2xl font-black tabular-nums text-[var(--status-info)] sm:text-3xl">
                                                    {report.network.avg_poe_watts !== null &&
                                                    report.network.avg_poe_watts !== undefined
                                                        ? `${report.network.avg_poe_watts.toFixed(1)}W`
                                                        : "—"}
                                                </div>
                                                {report.network.estimated_poe_kwh !== null &&
                                                    report.network.estimated_poe_kwh !== undefined && (
                                                        <div className="mt-0.5 text-[10.5px] text-white/45">
                                                            ~{report.network.estimated_poe_kwh} kWh
                                                        </div>
                                                    )}
                                            </div>
                                            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
                                                <div className="flex items-center gap-1 text-[10.5px] font-semibold text-white/55">
                                                    <Wifi className="h-3 w-3 shrink-0" /> Peak LAN
                                                </div>
                                                <div className="mt-1 font-mono text-2xl font-black tabular-nums text-[var(--status-ok)] sm:text-3xl">
                                                    {fmtCompact(report.network.peak_clients)}
                                                </div>
                                                <div className="mt-0.5 text-[10.5px] text-white/45">
                                                    devices
                                                </div>
                                            </div>
                                            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
                                                <div className="text-[10.5px] font-semibold text-white/55">
                                                    Automations
                                                </div>
                                                <div className="mt-1 font-mono text-2xl font-black tabular-nums text-[var(--status-warn)] sm:text-3xl">
                                                    {fmtCompact(report.automation_runs)}
                                                </div>
                                                <div className="mt-0.5 text-[10.5px] text-white/45">
                                                    rule runs
                                                </div>
                                            </div>
                                        </div>

                                        {report.top_actors[0] && (
                                            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--status-info)]/35 bg-[var(--status-info-bg)] px-4 py-3.5">
                                                <div className="min-w-0">
                                                    <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--status-info)]">
                                                        Household Commander
                                                    </div>
                                                    <div className="mt-0.5 truncate text-lg font-extrabold text-white">
                                                        {report.top_actors[0].name}
                                                    </div>
                                                </div>
                                                <div className="shrink-0 text-right font-mono">
                                                    <div className="text-lg font-black text-[var(--status-info)]">
                                                        {fmtCompact(report.top_actors[0].count)}
                                                    </div>
                                                    <div className="text-[10.5px] text-white/55">
                                                        {Math.round(report.top_actors[0].share_pct)}% of cmds
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Slide 5: Persona Finale */}
                                {slide === 5 && (
                                    <div className="space-y-5 text-center">
                                        <div
                                            className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl border shadow-lg"
                                            style={{
                                                borderColor: `color-mix(in srgb, ${slideMeta.accent} 44%, transparent)`,
                                                background: `linear-gradient(135deg, color-mix(in srgb, ${slideMeta.accent} 20%, transparent) 0%, color-mix(in srgb, var(--chart-4) 28%, transparent) 100%)`,
                                                color: slideMeta.accent,
                                                boxShadow: `0 0 36px color-mix(in srgb, ${slideMeta.accent} 26%, transparent)`,
                                            }}
                                        >
                                            <Award className="h-8 w-8" />
                                        </div>

                                        <div className="space-y-2">
                                            <div
                                                className="text-[11px] font-bold tracking-[0.2em] uppercase"
                                                style={{ color: slideMeta.accent }}
                                            >
                                                Your {year} Home Archetype
                                            </div>
                                            <h2 className="text-3xl font-black tracking-tight text-white sm:text-5xl">
                                                {report.wrapped.persona_title}
                                            </h2>
                                            <p className="mx-auto max-w-lg text-xs leading-relaxed text-white/70 sm:text-sm">
                                                {report.wrapped.persona_tagline}
                                            </p>
                                        </div>

                                        <div className="flex flex-wrap items-center justify-center gap-2">
                                            {report.wrapped.persona_traits.map((trait) => (
                                                <span
                                                    key={trait}
                                                    className="rounded-full border border-white/15 bg-white/[0.06] px-3.5 py-1 text-xs font-semibold text-white/90"
                                                >
                                                    {trait}
                                                </span>
                                            ))}
                                        </div>

                                        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                                            <button
                                                type="button"
                                                onClick={() => downloadWrappedPoster(report, householdName)}
                                                className="sentinel-btn sentinel-btn-primary inline-flex h-11 cursor-pointer items-center gap-2 rounded-full px-6 text-xs font-bold text-[var(--accent-fg)] shadow-lg sm:text-sm"
                                            >
                                                <Download className="h-4 w-4" />
                                                Save Poster PNG
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => goToSlide(0)}
                                                className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-full border border-white/20 bg-white/10 px-5 text-xs font-semibold text-white transition hover:bg-white/15 sm:text-sm"
                                            >
                                                <RotateCcw className="h-3.5 w-3.5" />
                                                Replay
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Subtle Scroll Cue at Bottom of Hero Fold */}
                            <div
                                className={`flex justify-center transition-opacity duration-300 ${
                                    scrolledDown ? "opacity-40" : "opacity-100"
                                }`}
                            >
                                <button
                                    type="button"
                                    onClick={scrollToDeepDive}
                                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-4 py-2 text-xs font-semibold text-white/85 transition hover:border-white/35 hover:text-white active:scale-95"
                                >
                                    <ChevronDown
                                        className="h-4 w-4 animate-bounce"
                                        style={{ color: slideMeta.accent }}
                                    />
                                    <span>Scroll down for extra stats</span>
                                </button>
                            </div>
                        </div>

                        {/* ── Second Fold: Always-Present Scrollable Deep Dive Breakdown ── */}
                        <div
                            ref={deepDiveRef}
                            className="scroll-mt-3 rounded-[26px] border border-white/15 bg-black/80 p-5 shadow-2xl sm:p-6"
                        >
                            <div className="mb-4 flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                                <div className="flex items-center gap-2">
                                    <span
                                        className="h-2 w-2 rounded-full"
                                        style={{ backgroundColor: slideMeta.accent }}
                                    />
                                    <span className="text-xs font-bold uppercase tracking-wider text-white/90">
                                        {slideMeta.badge} · Deep Dive
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    onClick={scrollToTop}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-white/70 transition hover:border-white/25 hover:text-white"
                                >
                                    <ChevronUp className="h-3.5 w-3.5" />
                                    <span>Top</span>
                                </button>
                            </div>
                            {renderDeepStats(report)}
                        </div>
                    </div>
                )}
            </div>

            {/* Bottom Manual Navigation Controls */}
            <div className="relative z-20 mx-auto flex w-full max-w-2xl items-center justify-between gap-2 px-4 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
                <button
                    type="button"
                    onClick={prevSlide}
                    className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-4 text-xs font-semibold text-white transition hover:border-white/40 active:scale-95"
                >
                    <ChevronLeft className="h-4 w-4" />
                    <span className="hidden xs:inline sm:inline">Previous</span>
                </button>
                <div className="flex flex-col items-center text-center">
                    <span className="font-mono text-xs font-bold text-white">
                        {slide + 1} / {TOTAL_SLIDES}
                    </span>
                    <span className="text-[10px] text-white/50 sm:hidden">
                        Swipe ← → pages · Scroll ↕ stats
                    </span>
                </div>
                <button
                    type="button"
                    onClick={nextSlide}
                    className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-4 text-xs font-semibold text-white transition hover:border-white/40 active:scale-95"
                >
                    <span>{slide === TOTAL_SLIDES - 1 ? "Restart" : "Next"}</span>
                    <ChevronRight className="h-4 w-4" />
                </button>
            </div>
        </div>
    );
}
