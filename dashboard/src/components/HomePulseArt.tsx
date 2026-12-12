import { useEffect, useMemo, useRef } from "react";

interface Palette2D {
    accent: string;
    ok: string;
    warn: string;
    info: string;
    err: string;
    chart1: string;
    chart2: string;
    chart3: string;
    chart4: string;
    chart5: string;
    chart6: string;
    text: string;
    muted: string;
    surface: string;
}

interface SlideAuroraTheme {
    primary: string;
    secondary: string;
    tertiary: string;
    meshBg: string;
}

function readVar(prop: string, fallback: string): string {
    if (typeof window === "undefined") return fallback;
    return getComputedStyle(document.documentElement).getPropertyValue(prop).trim() || fallback;
}

function readPalette(): Palette2D {
    return {
        accent: readVar("--accent", "rgb(254, 128, 25)"),
        ok: readVar("--status-ok", "rgb(184, 187, 38)"),
        warn: readVar("--status-warn", "rgb(250, 189, 47)"),
        info: readVar("--status-info", "rgb(131, 165, 152)"),
        err: readVar("--status-err", "rgb(251, 73, 52)"),
        chart1: readVar("--chart-1", "rgb(254, 128, 25)"),
        chart2: readVar("--chart-2", "rgb(184, 187, 38)"),
        chart3: readVar("--chart-3", "rgb(131, 165, 152)"),
        chart4: readVar("--chart-4", "rgb(211, 134, 155)"),
        chart5: readVar("--chart-5", "rgb(250, 189, 47)"),
        chart6: readVar("--chart-6", "rgb(142, 192, 124)"),
        text: readVar("--text-primary", "rgb(235, 219, 178)"),
        muted: readVar("--text-muted", "rgb(168, 153, 132)"),
        surface: readVar("--bg-surface-solid", "rgb(40, 40, 40)"),
    };
}

function buildWrappedThemes(p: Palette2D): SlideAuroraTheme[] {
    return [
        // Slide 0: Cover — Accent + Chart4 & Warmth
        {
            primary: p.chart1,
            secondary: p.chart4,
            tertiary: p.chart5,
            meshBg: "radial-gradient(ellipse 85% 65% at 18% 12%, color-mix(in srgb, var(--chart-1) 34%, transparent), transparent 60%), radial-gradient(ellipse 75% 65% at 86% 24%, color-mix(in srgb, var(--chart-4) 26%, transparent), transparent 62%), radial-gradient(ellipse 70% 60% at 50% 92%, color-mix(in srgb, var(--chart-5) 20%, transparent), transparent 64%)",
        },
        // Slide 1: Home Rhythm — Chart4 + Info & Accent
        {
            primary: p.chart4,
            secondary: p.chart3,
            tertiary: p.accent,
            meshBg: "radial-gradient(ellipse 85% 65% at 80% 14%, color-mix(in srgb, var(--chart-4) 34%, transparent), transparent 60%), radial-gradient(ellipse 75% 65% at 15% 78%, color-mix(in srgb, var(--chart-3) 28%, transparent), transparent 62%), radial-gradient(ellipse 70% 60% at 52% 45%, color-mix(in srgb, var(--accent) 18%, transparent), transparent 66%)",
        },
        // Slide 2: Perimeter & Cameras — Ok + Chart6 & Warn
        {
            primary: p.ok,
            secondary: p.chart6,
            tertiary: p.warn,
            meshBg: "radial-gradient(ellipse 85% 65% at 20% 18%, color-mix(in srgb, var(--status-ok) 32%, transparent), transparent 60%), radial-gradient(ellipse 75% 65% at 85% 75%, color-mix(in srgb, var(--chart-6) 24%, transparent), transparent 62%), radial-gradient(ellipse 65% 55% at 74% 18%, color-mix(in srgb, var(--status-warn) 18%, transparent), transparent 60%)",
        },
        // Slide 3: Comfort & Lighting — Accent + Err & Warn
        {
            primary: p.accent,
            secondary: p.err,
            tertiary: p.warn,
            meshBg: "radial-gradient(ellipse 85% 65% at 22% 20%, color-mix(in srgb, var(--accent) 34%, transparent), transparent 60%), radial-gradient(ellipse 75% 65% at 84% 72%, color-mix(in srgb, var(--status-err) 26%, transparent), transparent 62%), radial-gradient(ellipse 70% 60% at 55% 8%, color-mix(in srgb, var(--status-warn) 20%, transparent), transparent 60%)",
        },
        // Slide 4: Engine Room — Info + Chart6 & Ok
        {
            primary: p.info,
            secondary: p.chart3,
            tertiary: p.chart6,
            meshBg: "radial-gradient(ellipse 85% 65% at 78% 16%, color-mix(in srgb, var(--status-info) 34%, transparent), transparent 60%), radial-gradient(ellipse 75% 65% at 16% 78%, color-mix(in srgb, var(--chart-3) 26%, transparent), transparent 62%), radial-gradient(ellipse 65% 55% at 50% 90%, color-mix(in srgb, var(--chart-6) 18%, transparent), transparent 60%)",
        },
        // Slide 5: Persona Finale — Warn + Chart4 & Accent
        {
            primary: p.warn,
            secondary: p.chart4,
            tertiary: p.chart1,
            meshBg: "radial-gradient(ellipse 85% 65% at 50% 12%, color-mix(in srgb, var(--status-warn) 30%, transparent), transparent 58%), radial-gradient(ellipse 80% 65% at 14% 76%, color-mix(in srgb, var(--chart-4) 32%, transparent), transparent 62%), radial-gradient(ellipse 75% 65% at 88% 72%, color-mix(in srgb, var(--chart-1) 26%, transparent), transparent 62%)",
        },
    ];
}

interface BokehParticle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    r: number;
    alpha: number;
    phase: number;
    tone: 0 | 1 | 2;
}

/**
 * Precision Telemetry Dial (hero mode) & Cinematic Aurora Bokeh Backdrop (wrapped mode).
 *
 * - Hero mode: Precision 24-hour polar activity dial with smooth polar area ribbon,
 *   luminous capsule rays, glowing peak beacon, and a refined geometric Sentinel pulse core.
 * - Wrapped mode: Full-bleed per-slide atmospheric aurora mesh with soft volumetric
 *   floating bokeh particles — zero clutter or noisy vector overlays.
 */
export function HomePulseArt({
    mode = "hero",
    slideIndex = 0,
    hourlyActivity,
    energyLevel = 0.65,
    peakHour = 19,
    className = "",
}: {
    mode?: "hero" | "wrapped";
    slideIndex?: number;
    hourlyActivity?: number[];
    energyLevel?: number;
    peakHour?: number;
    className?: string;
}) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const slideRef = useRef(slideIndex);
    const energyRef = useRef(energyLevel);

    useEffect(() => {
        slideRef.current = slideIndex;
    }, [slideIndex]);

    useEffect(() => {
        energyRef.current = energyLevel;
    }, [energyLevel]);

    const { radialRays, ribbonPath, ticks } = useMemo(() => {
        const vals =
            hourlyActivity && hourlyActivity.length === 24
                ? hourlyActivity
                : Array.from({ length: 24 }, (_, i) => 18 + Math.round(Math.sin(i * 0.55) * 10 + 10));
        const maxVal = Math.max(1, ...vals);
        const cx = 200;
        const cy = 200;
        const innerR = 78;
        const maxBarLen = 62;

        const rays = vals.map((val, i) => {
            const angle = (i / 24) * Math.PI * 2 - Math.PI / 2;
            const norm = val / maxVal;
            const len = 10 + norm * maxBarLen;
            const outerR = innerR + len;
            return {
                hour: i,
                norm,
                x1: cx + Math.cos(angle) * innerR,
                y1: cy + Math.sin(angle) * innerR,
                x2: cx + Math.cos(angle) * outerR,
                y2: cy + Math.sin(angle) * outerR,
                tipX: cx + Math.cos(angle) * (outerR + 8),
                tipY: cy + Math.sin(angle) * (outerR + 8),
                isNight: i >= 22 || i <= 4,
                isPeak: i === peakHour,
            };
        });

        // Smooth closed polar wave ribbon passing through ray tips
        const pts = rays.map((r) => ({ x: r.x2, y: r.y2 }));
        let d = "";
        if (pts.length >= 3) {
            const n = pts.length;
            const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
                x: (a.x + b.x) / 2,
                y: (a.y + b.y) / 2,
            });
            const start = mid(pts[n - 1]!, pts[0]!);
            d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)}`;
            for (let i = 0; i < n; i++) {
                const cur = pts[i]!;
                const nxt = pts[(i + 1) % n]!;
                const m = mid(cur, nxt);
                d += ` Q ${cur.x.toFixed(1)} ${cur.y.toFixed(1)} ${m.x.toFixed(1)} ${m.y.toFixed(1)}`;
            }
            d += " Z";
        }

        const dialTicks = Array.from({ length: 48 }, (_, i) => {
            const angle = (i / 48) * Math.PI * 2 - Math.PI / 2;
            const major = i % 12 === 0;
            const rIn = major ? 153 : 158;
            const rOut = 164;
            return {
                i,
                major,
                x1: cx + Math.cos(angle) * rIn,
                y1: cy + Math.sin(angle) * rIn,
                x2: cx + Math.cos(angle) * rOut,
                y2: cy + Math.sin(angle) * rOut,
            };
        });

        return { radialRays: rays, ribbonPath: d, ticks: dialTicks };
    }, [hourlyActivity, peakHour]);

    useEffect(() => {
        const container = containerRef.current;
        const canvas = canvasRef.current;
        if (!container || !canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        let disposed = false;
        let rafId = 0;
        let width = Math.max(1, container.clientWidth);
        let height = Math.max(1, container.clientHeight);
        let palette = readPalette();
        const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

        const particles: BokehParticle[] = [];
        const count = mode === "wrapped" ? 44 : 26;
        for (let i = 0; i < count; i++) {
            const s1 = (Math.sin(i * 12.9898) * 43758.5453) % 1;
            const s2 = (Math.sin(i * 78.233) * 43758.5453) % 1;
            const s3 = (Math.sin(i * 39.425) * 43758.5453) % 1;
            particles.push({
                x: Math.abs(s1) * width,
                y: Math.abs(s2) * height,
                vx: (Math.abs(s3) - 0.5) * (mode === "wrapped" ? 0.28 : 0.2),
                vy: -(0.08 + Math.abs(s1) * (mode === "wrapped" ? 0.26 : 0.16)),
                r: mode === "wrapped" ? 2.2 + Math.abs(s3) * 4.4 : 1.2 + Math.abs(s3) * 2.0,
                alpha: 0.2 + Math.abs(s2) * 0.45,
                phase: Math.abs(s1) * Math.PI * 2,
                tone: (i % 3) as 0 | 1 | 2,
            });
        }

        const resize = () => {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const nextW = Math.max(1, container.clientWidth);
            const nextH = Math.max(1, container.clientHeight);
            for (const p of particles) {
                p.x = (p.x / width) * nextW;
                p.y = (p.y / height) * nextH;
            }
            width = nextW;
            height = nextH;
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        resize();

        const ro = new ResizeObserver(resize);
        ro.observe(container);

        const themeObserver = new MutationObserver(() => {
            palette = readPalette();
        });
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme"],
        });

        const drawFrame = (nowMs: number) => {
            if (disposed) return;
            const t = nowMs * 0.001;
            const speed = reducedMotion ? 0 : 0.55 + energyRef.current * 0.55;
            ctx.clearRect(0, 0, width, height);

            const wrappedThemes = buildWrappedThemes(palette);
            const slideTheme = wrappedThemes[slideRef.current % wrappedThemes.length] ?? wrappedThemes[0]!;
            const colors: [string, string, string] =
                mode === "wrapped"
                    ? [slideTheme.primary, slideTheme.secondary, slideTheme.tertiary]
                    : [palette.accent, palette.ok, palette.warn];

            // Soft slowly drifting volumetric bokeh orbs
            for (const p of particles) {
                if (!reducedMotion) {
                    p.x += p.vx * speed + Math.sin(t * 0.4 + p.phase) * 0.14;
                    p.y += p.vy * speed;
                    if (p.x < -30) p.x = width + 30;
                    if (p.x > width + 30) p.x = -30;
                    if (p.y < -30) p.y = height + 30;
                    if (p.y > height + 30) p.y = -30;
                }
                const pulse = 0.72 + 0.28 * Math.sin(t * 1.4 + p.phase);
                const col = colors[p.tone];
                const outerR = p.r * (mode === "wrapped" ? 4.8 : 3.2);
                const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, outerR);
                grad.addColorStop(0, col);
                grad.addColorStop(1, "transparent");

                ctx.save();
                ctx.globalAlpha = p.alpha * pulse * (mode === "wrapped" ? 0.34 : 0.22);
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(p.x, p.y, outerR, 0, Math.PI * 2);
                ctx.fill();

                ctx.globalAlpha = p.alpha * pulse * 0.75;
                ctx.fillStyle = col;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 0.6, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }

            if (!reducedMotion) {
                rafId = window.requestAnimationFrame(drawFrame);
            }
        };

        rafId = window.requestAnimationFrame(drawFrame);

        return () => {
            disposed = true;
            window.cancelAnimationFrame(rafId);
            themeObserver.disconnect();
            ro.disconnect();
        };
    }, [mode]);

    const activeWrappedTheme = useMemo(() => {
        const themes = buildWrappedThemes(readPalette());
        return themes[slideIndex % themes.length] ?? themes[0]!;
    }, [slideIndex]);

    return (
        <div
            ref={containerRef}
            className={`relative h-full w-full overflow-hidden select-none ${className}`}
            aria-hidden="true"
        >
            {/* Cinematic Per-Slide Mesh Aurora (Wrapped) or Subtle Radial Wash (Hero) */}
            {mode === "wrapped" && (
                <div
                    className="pointer-events-none absolute inset-0 transition-all duration-700 ease-out"
                    style={{ backgroundImage: activeWrappedTheme.meshBg }}
                />
            )}

            {/* 60fps Volumetric Bokeh Canvas */}
            <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />

            {/* Precision 24-Hour Telemetry Dial for Stats Hero Mode */}
            {mode === "hero" && (
                <svg
                    viewBox="0 0 400 400"
                    className="relative z-10 h-full w-full p-2"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                >
                    <defs>
                        <radialGradient id="sentinelDialAura" cx="50%" cy="50%" r="50%">
                            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
                            <stop offset="52%" stopColor="var(--accent)" stopOpacity="0.06" />
                            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                        </radialGradient>
                        <radialGradient id="sentinelRibbonFill" cx="50%" cy="50%" r="50%">
                            <stop offset="38%" stopColor="var(--accent)" stopOpacity="0.03" />
                            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.22" />
                        </radialGradient>
                        <linearGradient id="sentinelCoreGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                            <stop offset="0%" stopColor="var(--accent)" />
                            <stop offset="100%" stopColor="var(--status-warn)" />
                        </linearGradient>
                        <linearGradient id="sentinelWaveGrad" x1="0%" y1="50%" x2="100%" y2="50%">
                            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.2" />
                            <stop offset="50%" stopColor="var(--accent)" stopOpacity="1" />
                            <stop offset="100%" stopColor="var(--status-ok)" stopOpacity="0.35" />
                        </linearGradient>
                    </defs>

                    {/* Ambient Dial Glow */}
                    <circle cx="200" cy="200" r="154" fill="url(#sentinelDialAura)" />

                    {/* Outer Precision Bezel & 48-Tick Chronometer Scale */}
                    <circle
                        cx="200"
                        cy="200"
                        r="164"
                        stroke="var(--border-subtle)"
                        strokeOpacity="0.5"
                        strokeWidth="1"
                    />
                    {ticks.map((tk) => (
                        <line
                            key={tk.i}
                            x1={tk.x1}
                            y1={tk.y1}
                            x2={tk.x2}
                            y2={tk.y2}
                            stroke={tk.major ? "var(--accent)" : "var(--text-muted)"}
                            strokeOpacity={tk.major ? 0.7 : 0.25}
                            strokeWidth={tk.major ? 1.8 : 1}
                            strokeLinecap="round"
                        />
                    ))}

                    {/* Smooth Polar Activity Area Ribbon */}
                    {ribbonPath && (
                        <path
                            d={ribbonPath}
                            fill="url(#sentinelRibbonFill)"
                            stroke="var(--accent)"
                            strokeOpacity="0.35"
                            strokeWidth="1.25"
                        />
                    )}

                    {/* Inner Base Ring */}
                    <circle
                        cx="200"
                        cy="200"
                        r="76"
                        stroke="var(--border-strong)"
                        strokeOpacity="0.45"
                        strokeWidth="1"
                    />

                    {/* 24-Hour Capsule Rays */}
                    {radialRays.map((ray) => {
                        const strokeColor = ray.isPeak
                            ? "var(--accent)"
                            : ray.isNight
                              ? "var(--status-warn)"
                              : "var(--accent)";
                        const opacity = ray.isPeak ? 1 : 0.34 + ray.norm * 0.56;
                        return (
                            <g key={ray.hour}>
                                <line
                                    x1={ray.x1}
                                    y1={ray.y1}
                                    x2={ray.x2}
                                    y2={ray.y2}
                                    stroke={strokeColor}
                                    strokeOpacity={opacity}
                                    strokeWidth={ray.isPeak ? 5.5 : 3.4}
                                    strokeLinecap="round"
                                />
                                {ray.isPeak && (
                                    <>
                                        <circle
                                            cx={ray.tipX}
                                            cy={ray.tipY}
                                            r="7.5"
                                            fill="var(--accent)"
                                            fillOpacity="0.22"
                                        />
                                        <circle cx={ray.tipX} cy={ray.tipY} r="3.6" fill="var(--accent)" />
                                    </>
                                )}
                            </g>
                        );
                    })}

                    {/* Minimal Clock Labels */}
                    <g
                        fill="var(--text-muted)"
                        fontSize="9.5"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fontWeight="600"
                        textAnchor="middle"
                    >
                        <text x="200" y="24">
                            12A
                        </text>
                        <text x="382" y="203">
                            6A
                        </text>
                        <text x="200" y="384">
                            12P
                        </text>
                        <text x="18" y="203">
                            6P
                        </text>
                    </g>

                    {/* Center Glass Core with Precision Sentinel Pulse Waveform */}
                    <g transform="translate(200 200)">
                        <circle
                            cx="0"
                            cy="0"
                            r="62"
                            fill="var(--bg-surface-solid)"
                            fillOpacity="0.92"
                            stroke="var(--border-strong)"
                            strokeOpacity="0.6"
                            strokeWidth="1.25"
                        />
                        <circle
                            cx="0"
                            cy="0"
                            r="54"
                            stroke="url(#sentinelCoreGrad)"
                            strokeOpacity="0.35"
                            strokeWidth="1.2"
                        />
                        {/* Clean Precision Pulse Line */}
                        <path
                            d="M -38 2 H -20 L -13 -14 L -4 18 L 6 -22 L 15 10 L 21 2 H 38"
                            stroke="url(#sentinelWaveGrad)"
                            strokeWidth="2.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        {/* Subtle Peak Hour Tag */}
                        <text
                            x="0"
                            y="34"
                            fill="var(--text-muted)"
                            fontSize="8.5"
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                            fontWeight="600"
                            letterSpacing="1.6"
                            textAnchor="middle"
                        >
                            PULSE · 24H
                        </text>
                    </g>
                </svg>
            )}
        </div>
    );
}
