import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    Activity,
    Award,
    Camera,
    ChevronLeft,
    ChevronRight,
    Download,
    Flame,
    Lightbulb,
    MoonStar,
    Pause,
    Play,
    Shield,
    Sparkles,
    Thermometer,
    Wifi,
    X,
    Zap,
} from "lucide-react";
import { api, type HouseholdStatsReport } from "../api/client";
import { HomePulseScene3D } from "./HomePulseScene3D";
import { toast } from "../store/toastStore";

const TOTAL_SLIDES = 6;
const SLIDE_DURATION_MS = 7_500;

function fmtNum(n: number): string {
    return new Intl.NumberFormat().format(Math.round(n));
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

    const bg = readVar("--bg-canvas", "#1d2021");
    const surface = readVar("--bg-surface-solid", "#282828");
    const accent = readVar("--accent", "#fe8019");
    const ok = readVar("--status-ok", "#b8bb26");
    const warn = readVar("--status-warn", "#fabd2f");
    const text = readVar("--text-primary", "#ebdbb2");
    const muted = readVar("--text-muted", "#a89984");

    // Background gradient
    const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, bg);
    grad.addColorStop(0.55, surface);
    grad.addColorStop(1, bg);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1080, 1350);

    // Subtle glowing orbital rings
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
    drawGlow(880, 240, 420, accent, 0.28);
    drawGlow(200, 1060, 440, ok, 0.18);
    drawGlow(820, 1120, 360, warn, 0.16);

    // Subtle geometric orbital lines
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(840, 260, 220, 95, -0.35, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(840, 260, 270, 115, 0.42, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Header badge
    ctx.fillStyle = accent;
    ctx.font = "700 26px system-ui, -apple-system, sans-serif";
    ctx.fillText(`SENTINEL · ${report.wrapped.year} HOME WRAPPED`, 76, 108);

    ctx.fillStyle = text;
    ctx.font = "800 66px system-ui, -apple-system, sans-serif";
    ctx.fillText(householdName, 76, 188);

    ctx.fillStyle = muted;
    ctx.font = "500 28px system-ui, -apple-system, sans-serif";
    ctx.fillText(`${report.wrapped.days_tracked} active days · 100% local & private`, 76, 236);

    // Persona Hero Card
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

    // 4 Stat Grid Cards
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

    // 24-Hour Pulse Waveform Footer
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
    const [autoPlay, setAutoPlay] = useState(true);

    // Mark current year's Wrapped as opened so the glowing Present icon in the menu settles back to normal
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

    const nextSlide = useCallback(() => {
        setSlide((s) => (s + 1 < TOTAL_SLIDES ? s + 1 : 0));
    }, []);

    const prevSlide = useCallback(() => {
        setSlide((s) => (s > 0 ? s - 1 : TOTAL_SLIDES - 1));
    }, []);

    // Auto-advance timer (stops on final persona slide so user can admire & save poster)
    useEffect(() => {
        if (!open || !autoPlay || slide >= TOTAL_SLIDES - 1 || isLoading) return;
        const timer = window.setTimeout(() => {
            setSlide((s) => Math.min(TOTAL_SLIDES - 1, s + 1));
        }, SLIDE_DURATION_MS);
        return () => window.clearTimeout(timer);
    }, [open, autoPlay, slide, isLoading]);

    // Keyboard navigation
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowRight") nextSlide();
            else if (e.key === "ArrowLeft") prevSlide();
            else if (e.key === " ") {
                e.preventDefault();
                setAutoPlay((v) => !v);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose, nextSlide, prevSlide]);

    if (!open) return null;

    const hourlyValues = report?.hourly_rhythm.map((h) => h.activity) ?? [];
    const maxHourActivity = Math.max(1, ...hourlyValues);
    const availableYears = report?.available_years ?? [currentYear];
    const totalCameraMoments = report
        ? report.security.total_motion + report.security.total_smart_detections
        : 0;

    return (
        <div className="fixed inset-0 z-[92] flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
            {/* Full-Bleed Reactive Three.js 3D Backdrop */}
            <div className="pointer-events-none absolute inset-0">
                <HomePulseScene3D
                    mode="wrapped"
                    slideIndex={slide}
                    hourlyActivity={hourlyValues}
                    energyLevel={0.95}
                />
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_42%,transparent_12%,color-mix(in_srgb,var(--bg-canvas)_82%,transparent)_82%)]" />
            </div>

            {/* Top Story Progress Bars & Header Controls */}
            <div className="relative z-20 mx-auto w-full max-w-3xl px-4 pt-[max(1rem,env(safe-area-inset-top))]">
                <div className="mb-3 grid grid-cols-6 gap-1.5">
                    {Array.from({ length: TOTAL_SLIDES }).map((_, idx) => (
                        <button
                            key={idx}
                            type="button"
                            onClick={() => setSlide(idx)}
                            aria-label={`Jump to slide ${idx + 1}`}
                            className="h-1.5 cursor-pointer overflow-hidden rounded-full bg-white/15"
                        >
                            <div
                                className={`h-full rounded-full transition-all duration-300 ${
                                    idx < slide
                                        ? "w-full bg-[var(--accent)]"
                                        : idx === slide
                                          ? "w-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]"
                                          : "w-0 bg-transparent"
                                }`}
                            />
                        </button>
                    ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                    <div className="sentinel-glass-bar inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold">
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>{year} Home Wrapped</span>
                        {availableYears.length > 1 && (
                            <select
                                value={year}
                                onChange={(e) => {
                                    setYear(Number(e.target.value));
                                    setSlide(0);
                                }}
                                aria-label="Select Wrapped year"
                                className="ml-1 cursor-pointer rounded-md bg-[var(--bg-canvas)]/70 px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)] focus:outline-none"
                            >
                                {availableYears.map((y) => (
                                    <option key={y} value={y}>
                                        {y}
                                    </option>
                                ))}
                            </select>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setAutoPlay((v) => !v)}
                            title={autoPlay ? "Pause story" : "Resume story"}
                            aria-label={autoPlay ? "Pause story" : "Resume story"}
                            className="sentinel-glass-bar flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                        >
                            {autoPlay ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close Home Wrapped"
                            className="sentinel-glass-bar flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                        >
                            <X className="h-4.5 w-4.5" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Center Story Stage */}
            <div className="relative z-10 flex min-h-0 flex-1 items-center justify-center px-4 py-6">
                {isLoading || !report ? (
                    <div className="sentinel-glass-bar flex items-center gap-3 rounded-2xl px-6 py-4 text-sm font-medium">
                        <Sparkles className="h-4 w-4 animate-spin text-[var(--accent)]" />
                        <span>Assembling your {year} Home Wrapped…</span>
                    </div>
                ) : (
                    <div className="w-full max-w-2xl">
                        {/* Slide 0: Opening Cover */}
                        {slide === 0 && (
                            <div className="sentinel-modal-in space-y-6 rounded-3xl border border-white/15 bg-[color-mix(in_srgb,var(--bg-surface-solid)_58%,transparent)] p-6 text-center shadow-2xl backdrop-blur-2xl sm:p-10">
                                <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3.5 py-1 text-xs font-bold tracking-wider uppercase text-[var(--accent)]">
                                    <Sparkles className="h-3.5 w-3.5" />
                                    {report.wrapped.is_december
                                        ? `December ${year} Edition`
                                        : `${year} Year in Review`}
                                </div>
                                <div className="space-y-2">
                                    <h1 className="text-3xl font-extrabold tracking-tight sm:text-5xl">
                                        {householdName}
                                    </h1>
                                    <p className="mx-auto max-w-md text-sm text-[var(--text-secondary)] sm:text-base">
                                        Every light dimmed, every perimeter alert, every degree of comfort —
                                        computed 100% locally on your own hardware.
                                    </p>
                                </div>
                                <div className="grid grid-cols-3 gap-3 pt-2">
                                    <div className="rounded-2xl border border-white/10 bg-black/25 p-3.5">
                                        <div className="font-mono text-2xl font-extrabold text-[var(--accent)] sm:text-3xl">
                                            {fmtNum(report.total_events)}
                                        </div>
                                        <div className="mt-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                                            Local Signals
                                        </div>
                                    </div>
                                    <div className="rounded-2xl border border-white/10 bg-black/25 p-3.5">
                                        <div className="font-mono text-2xl font-extrabold text-[var(--status-ok)] sm:text-3xl">
                                            {report.wrapped.days_tracked}
                                        </div>
                                        <div className="mt-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                                            Active Days
                                        </div>
                                    </div>
                                    <div className="rounded-2xl border border-white/10 bg-black/25 p-3.5">
                                        <div className="font-mono text-2xl font-extrabold text-[var(--status-warn)] sm:text-3xl">
                                            {report.tracked_resources}
                                        </div>
                                        <div className="mt-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                                            Smart Devices
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Slide 1: Home Rhythm */}
                        {slide === 1 && (
                            <div className="sentinel-modal-in space-y-5 rounded-3xl border border-white/15 bg-[color-mix(in_srgb,var(--bg-surface-solid)_60%,transparent)] p-6 shadow-2xl backdrop-blur-2xl sm:p-9">
                                <div className="flex items-center gap-2 text-xs font-bold tracking-wider uppercase text-[var(--accent)]">
                                    <Activity className="h-4 w-4" />
                                    Your Home&apos;s Daily Rhythm
                                </div>
                                <div className="flex flex-wrap items-end justify-between gap-4">
                                    <div>
                                        <div className="text-xs text-[var(--text-muted)]">
                                            Signature Peak Hour
                                        </div>
                                        <div className="font-mono text-4xl font-extrabold text-[var(--text-primary)] sm:text-5xl">
                                            {report.wrapped.signature_hour_label}
                                        </div>
                                    </div>
                                    <div className="rounded-2xl border border-white/10 bg-black/25 px-4 py-2.5 text-right">
                                        <div className="flex items-center justify-end gap-1.5 text-xs text-[var(--status-warn)]">
                                            <MoonStar className="h-3.5 w-3.5" />
                                            Night Owl Score
                                        </div>
                                        <div className="font-mono text-2xl font-bold">
                                            {Math.round(report.wrapped.night_owl_pct)}%
                                        </div>
                                    </div>
                                </div>

                                <div className="flex h-36 items-end gap-1 rounded-2xl border border-white/10 bg-black/25 p-3">
                                    {report.hourly_rhythm.map((h) => {
                                        const pct = Math.max(
                                            8,
                                            Math.round((h.activity / maxHourActivity) * 100),
                                        );
                                        const isPeak = h.hour === report.wrapped.signature_hour;
                                        return (
                                            <div
                                                key={h.hour}
                                                title={`${h.label}: ${h.activity} events`}
                                                className="flex h-full flex-1 flex-col justify-end"
                                            >
                                                <div
                                                    style={{ height: `${pct}%` }}
                                                    className={`w-full rounded-t-md transition-all ${
                                                        isPeak
                                                            ? "bg-[var(--accent)] shadow-[0_0_16px_var(--accent)]"
                                                            : h.hour >= 22 || h.hour <= 4
                                                              ? "bg-[var(--status-warn)]/70"
                                                              : "bg-[var(--status-ok)]/65"
                                                    }`}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                                <div className="flex justify-between font-mono text-[10.5px] text-[var(--text-muted)]">
                                    <span>12 AM</span>
                                    <span>6 AM</span>
                                    <span>12 PM</span>
                                    <span>6 PM</span>
                                    <span>11 PM</span>
                                </div>
                            </div>
                        )}

                        {/* Slide 2: Perimeter & Cameras */}
                        {slide === 2 && (
                            <div className="sentinel-modal-in space-y-5 rounded-3xl border border-white/15 bg-[color-mix(in_srgb,var(--bg-surface-solid)_60%,transparent)] p-6 shadow-2xl backdrop-blur-2xl sm:p-9">
                                <div className="flex items-center gap-2 text-xs font-bold tracking-wider uppercase text-[var(--status-warn)]">
                                    <Shield className="h-4 w-4" />
                                    Perimeter &amp; Cameras
                                </div>
                                <div>
                                    <div className="font-mono text-4xl font-extrabold sm:text-6xl">
                                        {fmtNum(totalCameraMoments)}
                                    </div>
                                    <p className="mt-1 text-sm text-[var(--text-secondary)]">
                                        camera moments captured privately without a single cloud subscription.
                                    </p>
                                </div>

                                {report.security.top_cameras[0] && (
                                    <div className="flex items-center justify-between rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/30 px-4 py-3">
                                        <div className="flex items-center gap-3">
                                            <Camera className="h-5 w-5 text-[var(--accent)]" />
                                            <div>
                                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                                    MVP Camera
                                                </div>
                                                <div className="text-base font-bold">
                                                    {report.security.top_cameras[0].name}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="font-mono text-lg font-bold">
                                            {fmtNum(report.security.top_cameras[0].count)}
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
                                            className="rounded-xl border border-white/10 bg-black/25 p-3 text-center"
                                        >
                                            <div className="font-mono text-xl font-bold">
                                                {fmtNum(item.val)}
                                            </div>
                                            <div className="text-[11px] text-[var(--text-muted)]">
                                                {item.label}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Slide 3: Climate & Lighting Atmosphere */}
                        {slide === 3 && (
                            <div className="sentinel-modal-in space-y-5 rounded-3xl border border-white/15 bg-[color-mix(in_srgb,var(--bg-surface-solid)_60%,transparent)] p-6 shadow-2xl backdrop-blur-2xl sm:p-9">
                                <div className="flex items-center gap-2 text-xs font-bold tracking-wider uppercase text-[var(--status-ok)]">
                                    <Thermometer className="h-4 w-4" />
                                    Comfort &amp; Lighting Mood
                                </div>
                                <div className="grid gap-4 sm:grid-cols-2">
                                    <div className="space-y-2 rounded-2xl border border-white/10 bg-black/25 p-5">
                                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                                            <Flame className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            Average Indoor Temp
                                        </div>
                                        <div className="font-mono text-4xl font-extrabold text-[var(--accent)]">
                                            {report.climate.avg_temp_f !== null &&
                                            report.climate.avg_temp_f !== undefined
                                                ? `${report.climate.avg_temp_f.toFixed(1)}°F`
                                                : "—"}
                                        </div>
                                        <div className="text-xs text-[var(--text-secondary)]">
                                            {report.climate.min_temp_f !== null &&
                                            report.climate.min_temp_f !== undefined &&
                                            report.climate.max_temp_f !== null &&
                                            report.climate.max_temp_f !== undefined
                                                ? `Swung between ${report.climate.min_temp_f.toFixed(1)}°F and ${report.climate.max_temp_f.toFixed(1)}°F`
                                                : "Steady indoor comfort"}
                                            {report.climate.avg_humidity_pct !== null &&
                                            report.climate.avg_humidity_pct !== undefined
                                                ? ` · ${Math.round(report.climate.avg_humidity_pct)}% humidity`
                                                : ""}
                                        </div>
                                    </div>

                                    <div className="space-y-2 rounded-2xl border border-white/10 bg-black/25 p-5">
                                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                                            <Lightbulb className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                            Lighting Shifts
                                        </div>
                                        <div className="font-mono text-4xl font-extrabold text-[var(--status-warn)]">
                                            {fmtNum(
                                                report.lighting.light_events + report.lighting.light_commands,
                                            )}
                                        </div>
                                        <div className="text-xs text-[var(--text-secondary)]">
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

                        {/* Slide 4: Network, Power & Household Commander */}
                        {slide === 4 && (
                            <div className="sentinel-modal-in space-y-5 rounded-3xl border border-white/15 bg-[color-mix(in_srgb,var(--bg-surface-solid)_60%,transparent)] p-6 shadow-2xl backdrop-blur-2xl sm:p-9">
                                <div className="flex items-center gap-2 text-xs font-bold tracking-wider uppercase text-[var(--accent)]">
                                    <Zap className="h-4 w-4" />
                                    The Engine Room
                                </div>
                                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                                    <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            Avg Rack PoE
                                        </div>
                                        <div className="mt-1 font-mono text-2xl font-extrabold text-[var(--accent)]">
                                            {report.network.avg_poe_watts !== null &&
                                            report.network.avg_poe_watts !== undefined
                                                ? `${report.network.avg_poe_watts.toFixed(1)}W`
                                                : "—"}
                                        </div>
                                        {report.network.estimated_poe_kwh !== null &&
                                            report.network.estimated_poe_kwh !== undefined && (
                                                <div className="text-[11px] text-[var(--text-muted)]">
                                                    ~{report.network.estimated_poe_kwh} kWh
                                                </div>
                                            )}
                                    </div>
                                    <div className="rounded-2xl border border-white/10 bg-black/25 p-4">
                                        <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                            <Wifi className="h-3 w-3" /> Peak Devices
                                        </div>
                                        <div className="mt-1 font-mono text-2xl font-extrabold text-[var(--status-ok)]">
                                            {fmtNum(report.network.peak_clients)}
                                        </div>
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            on local LAN
                                        </div>
                                    </div>
                                    <div className="col-span-2 rounded-2xl border border-white/10 bg-black/25 p-4 sm:col-span-1">
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            Automations
                                        </div>
                                        <div className="mt-1 font-mono text-2xl font-extrabold text-[var(--status-warn)]">
                                            {fmtNum(report.automation_runs)}
                                        </div>
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            silent rule runs
                                        </div>
                                    </div>
                                </div>

                                {report.top_actors[0] && (
                                    <div className="rounded-2xl border border-white/12 bg-black/30 px-4 py-3.5">
                                        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            Household Commander
                                        </div>
                                        <div className="mt-1 flex items-center justify-between gap-2">
                                            <span className="text-lg font-bold">
                                                {report.top_actors[0].name}
                                            </span>
                                            <span className="font-mono text-sm font-semibold text-[var(--accent)]">
                                                {fmtNum(report.top_actors[0].count)} commands (
                                                {Math.round(report.top_actors[0].share_pct)}%)
                                            </span>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Slide 5: Persona Finale + Shareable Poster Export */}
                        {slide === 5 && (
                            <div className="sentinel-modal-in space-y-6 rounded-3xl border border-[var(--accent)]/45 bg-[color-mix(in_srgb,var(--bg-surface-solid)_66%,transparent)] p-6 text-center shadow-2xl backdrop-blur-2xl sm:p-10">
                                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)] shadow-[0_0_28px_var(--accent-soft)]">
                                    <Award className="h-7 w-7" />
                                </div>
                                <div className="space-y-2">
                                    <div className="text-xs font-bold tracking-[0.18em] uppercase text-[var(--accent)]">
                                        Your {year} Home Archetype
                                    </div>
                                    <h2 className="text-3xl font-extrabold tracking-tight sm:text-5xl">
                                        {report.wrapped.persona_title}
                                    </h2>
                                    <p className="mx-auto max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
                                        {report.wrapped.persona_tagline}
                                    </p>
                                </div>

                                <div className="flex flex-wrap items-center justify-center gap-2">
                                    {report.wrapped.persona_traits.map((trait) => (
                                        <span
                                            key={trait}
                                            className="rounded-full border border-white/15 bg-black/30 px-3.5 py-1 text-xs font-semibold text-[var(--text-primary)]"
                                        >
                                            {trait}
                                        </span>
                                    ))}
                                </div>

                                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => downloadWrappedPoster(report, householdName)}
                                        className="sentinel-btn sentinel-btn-primary inline-flex h-11 cursor-pointer items-center gap-2 rounded-full px-6 text-sm font-semibold text-[var(--accent-fg)] shadow-lg"
                                    >
                                        <Download className="h-4 w-4" />
                                        Save Poster PNG
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setSlide(0)}
                                        className="sentinel-glass-bar inline-flex h-11 cursor-pointer items-center gap-2 rounded-full px-5 text-sm font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                                    >
                                        Replay Story
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Bottom Navigation Controls */}
            <div className="relative z-20 mx-auto flex w-full max-w-2xl items-center justify-between px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
                <button
                    type="button"
                    onClick={prevSlide}
                    className="sentinel-glass-bar inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-4 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] active:scale-95"
                >
                    <ChevronLeft className="h-4 w-4" />
                    Previous
                </button>
                <span className="font-mono text-xs text-[var(--text-muted)]">
                    {slide + 1} / {TOTAL_SLIDES}
                </span>
                <button
                    type="button"
                    onClick={nextSlide}
                    className="sentinel-glass-bar inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-4 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] active:scale-95"
                >
                    {slide === TOTAL_SLIDES - 1 ? "Restart" : "Next"}
                    <ChevronRight className="h-4 w-4" />
                </button>
            </div>
        </div>
    );
}
