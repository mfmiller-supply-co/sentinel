import { useEffect, useMemo, useRef } from "react";

interface Palette2D {
    accent: string;
    ok: string;
    warn: string;
    text: string;
    muted: string;
    surface: string;
}

function readVar(prop: string, fallback: string): string {
    if (typeof window === "undefined") return fallback;
    return getComputedStyle(document.documentElement).getPropertyValue(prop).trim() || fallback;
}

function readPalette(): Palette2D {
    return {
        accent: readVar("--accent", "#fe8019"),
        ok: readVar("--status-ok", "#b8bb26"),
        warn: readVar("--status-warn", "#fabd2f"),
        text: readVar("--text-primary", "#ebdbb2"),
        muted: readVar("--text-muted", "#a89984"),
        surface: readVar("--bg-surface-solid", "#282828"),
    };
}

interface Particle {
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
 * Retina-sharp SVG Vector Art + 60fps HTML5 2D Canvas Particle & Geometric Pattern Engine.
 *
 * - Hero mode: Minimalist architectural house crest centered inside a real 24-hour
 *   radial data-driven vector pulse mandala, backed by live interactive particles & constellations.
 * - Wrapped mode: Full-bleed kinetic geometric patterns, glowing theme-synced aurora orbs,
 *   and reactive particle choreography tailored to each of the 6 Annual Wrapped slides.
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

    // Precompute crisp 24-hour radial vector rays around the house emblem
    const radialRays = useMemo(() => {
        const vals =
            hourlyActivity && hourlyActivity.length === 24
                ? hourlyActivity
                : Array.from({ length: 24 }, (_, i) => 18 + Math.round(Math.sin(i * 0.55) * 10 + 10));
        const maxVal = Math.max(1, ...vals);
        const cx = 200;
        const cy = 200;
        const innerR = 76;
        const maxBarLen = 58;

        return vals.map((val, i) => {
            const angle = (i / 24) * Math.PI * 2 - Math.PI / 2;
            const norm = val / maxVal;
            const len = 10 + norm * maxBarLen;
            const x1 = cx + Math.cos(angle) * innerR;
            const y1 = cy + Math.sin(angle) * innerR;
            const x2 = cx + Math.cos(angle) * (innerR + len);
            const y2 = cy + Math.sin(angle) * (innerR + len);
            const dotX = cx + Math.cos(angle) * (innerR + len + 7);
            const dotY = cy + Math.sin(angle) * (innerR + len + 7);
            const isNight = i >= 22 || i <= 4;
            const isPeak = i === peakHour;
            return {
                hour: i,
                x1,
                y1,
                x2,
                y2,
                dotX,
                dotY,
                norm,
                isNight,
                isPeak,
            };
        });
    }, [hourlyActivity, peakHour]);

    // 60fps Lightweight 2D Canvas Particle + Constellation + Aurora Engine
    useEffect(() => {
        const container = containerRef.current;
        const canvas = canvasRef.current;
        if (!container || !canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const reducedMotion =
            typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const isDecember = new Date().getMonth() === 11;

        let palette = readPalette();
        const themeObserver = new MutationObserver(() => {
            palette = readPalette();
        });
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme", "data-skin"],
        });

        let width = container.clientWidth || 320;
        let height = container.clientHeight || 260;

        const resize = () => {
            width = container.clientWidth || 320;
            height = container.clientHeight || 260;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.max(1, Math.floor(width * dpr));
            canvas.height = Math.max(1, Math.floor(height * dpr));
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        resize();
        const ro = new ResizeObserver(resize);
        ro.observe(container);

        const count = mode === "wrapped" ? 72 : 42;
        const particles: Particle[] = Array.from({ length: count }, (_, i) => {
            const seedA = ((i * 7919) % 1000) / 1000;
            const seedB = ((i * 3571) % 1000) / 1000;
            const seedC = ((i * 104729) % 1000) / 1000;
            const speed = 0.18 + seedC * 0.36;
            const angle = seedA * Math.PI * 2;
            return {
                x: seedA * width,
                y: seedB * height,
                vx: isDecember ? (seedC - 0.5) * 0.25 : Math.cos(angle) * speed,
                vy: isDecember ? 0.22 + seedC * 0.38 : Math.sin(angle) * speed - 0.08,
                r: mode === "wrapped" ? 1.6 + seedC * 2.6 : 1.3 + seedC * 2.1,
                alpha: 0.25 + seedB * 0.55,
                phase: seedA * Math.PI * 2,
                tone: (i % 3) as 0 | 1 | 2,
            };
        });

        const pointer = { x: -9999, y: -9999, active: false };
        const onPointerMove = (e: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            pointer.x = e.clientX - rect.left;
            pointer.y = e.clientY - rect.top;
            pointer.active = true;
        };
        const onPointerLeave = () => {
            pointer.active = false;
        };
        container.addEventListener("pointermove", onPointerMove);
        container.addEventListener("pointerleave", onPointerLeave);

        let rafId = 0;
        let disposed = false;
        const start = performance.now();

        const pickColor = (tone: 0 | 1 | 2, slide: number): string => {
            if (mode === "wrapped") {
                if (slide === 2) return tone === 0 ? palette.warn : tone === 1 ? palette.ok : palette.accent;
                if (slide === 3) return tone === 0 ? palette.ok : tone === 1 ? palette.warn : palette.accent;
                if (slide === 4) return tone === 0 ? palette.accent : tone === 1 ? palette.ok : palette.text;
            }
            if (isDecember && tone === 2) return palette.text;
            return tone === 0 ? palette.accent : tone === 1 ? palette.ok : palette.warn;
        };

        const drawFrame = (now: number) => {
            if (disposed) return;
            const t = reducedMotion ? 0 : (now - start) * 0.001;
            const slide = slideRef.current;
            const speedMul = 0.7 + Math.min(1.2, energyRef.current) * 0.5;

            ctx.clearRect(0, 0, width, height);

            // 1. Soft drifting theme-reactive aurora blobs
            const orb1X = width * (0.28 + Math.sin(t * 0.32 + slide) * 0.14);
            const orb1Y = height * (0.35 + Math.cos(t * 0.27) * 0.14);
            const orb1R = Math.min(width, height) * (mode === "wrapped" ? 0.58 : 0.62);
            const g1 = ctx.createRadialGradient(orb1X, orb1Y, 0, orb1X, orb1Y, orb1R);
            g1.addColorStop(0, palette.accent);
            g1.addColorStop(1, "transparent");
            ctx.save();
            ctx.globalAlpha = mode === "wrapped" ? 0.16 : 0.13;
            ctx.fillStyle = g1;
            ctx.fillRect(0, 0, width, height);

            const orb2X = width * (0.74 + Math.cos(t * 0.25 + slide * 0.7) * 0.14);
            const orb2Y = height * (0.68 + Math.sin(t * 0.3) * 0.12);
            const orb2R = Math.min(width, height) * (mode === "wrapped" ? 0.52 : 0.54);
            const g2 = ctx.createRadialGradient(orb2X, orb2Y, 0, orb2X, orb2Y, orb2R);
            g2.addColorStop(0, slide === 2 ? palette.warn : palette.ok);
            g2.addColorStop(1, "transparent");
            ctx.globalAlpha = mode === "wrapped" ? 0.13 : 0.1;
            ctx.fillStyle = g2;
            ctx.fillRect(0, 0, width, height);
            ctx.restore();

            // 2. Update & render luminous bokeh particles + subtle constellation filaments
            const linkDist = mode === "wrapped" ? 96 : 74;
            for (let i = 0; i < particles.length; i++) {
                const p = particles[i];
                if (!p) continue;
                if (!reducedMotion) {
                    const drift = Math.sin(t * 0.8 + p.phase) * 0.14;
                    p.x += (p.vx + drift) * speedMul;
                    p.y += p.vy * speedMul;

                    // Gentle pointer interaction ripple
                    if (pointer.active) {
                        const dx = p.x - pointer.x;
                        const dy = p.y - pointer.y;
                        const d2 = dx * dx + dy * dy;
                        if (d2 > 1 && d2 < 9000) {
                            const f = (1 - Math.sqrt(d2) / 95) * 0.65;
                            p.x += (dx / Math.sqrt(d2)) * f;
                            p.y += (dy / Math.sqrt(d2)) * f;
                        }
                    }

                    if (p.x < -12) p.x = width + 12;
                    if (p.x > width + 12) p.x = -12;
                    if (p.y < -12) p.y = height + 12;
                    if (p.y > height + 12) p.y = -12;
                }
            }

            // Constellation connector lines (clean geometric network vibe on hero & Engine Room slide)
            const showLinks = mode === "hero" || slide === 4 || slide === 0;
            if (showLinks) {
                ctx.save();
                ctx.lineWidth = 0.8;
                ctx.strokeStyle = palette.accent;
                for (let i = 0; i < particles.length; i++) {
                    const a = particles[i];
                    if (!a) continue;
                    for (let j = i + 1; j < particles.length; j++) {
                        const b = particles[j];
                        if (!b) continue;
                        const dx = a.x - b.x;
                        const dy = a.y - b.y;
                        const d2 = dx * dx + dy * dy;
                        if (d2 < linkDist * linkDist) {
                            const strength = 1 - Math.sqrt(d2) / linkDist;
                            ctx.globalAlpha = strength * (mode === "wrapped" ? 0.16 : 0.18);
                            ctx.beginPath();
                            ctx.moveTo(a.x, a.y);
                            ctx.lineTo(b.x, b.y);
                            ctx.stroke();
                        }
                    }
                }
                ctx.restore();
            }

            // Draw soft glowing circular particles
            for (let i = 0; i < particles.length; i++) {
                const p = particles[i];
                if (!p) continue;
                const twinkle = 0.65 + 0.35 * Math.sin(t * 2.1 + p.phase);
                const col = pickColor(p.tone, slide);

                // Soft outer halo
                ctx.save();
                ctx.globalAlpha = p.alpha * twinkle * 0.28;
                ctx.fillStyle = col;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 3.1, 0, Math.PI * 2);
                ctx.fill();

                // Crisp bright core
                ctx.globalAlpha = p.alpha * twinkle * 0.9;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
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
            container.removeEventListener("pointermove", onPointerMove);
            container.removeEventListener("pointerleave", onPointerLeave);
        };
    }, [mode]);

    return (
        <div
            ref={containerRef}
            className={`relative h-full w-full overflow-hidden select-none ${className}`}
            aria-hidden="true"
        >
            {/* Subtle Architectural Dot-Grid / Geometric Background Pattern */}
            <div
                className="pointer-events-none absolute inset-0 opacity-45"
                style={{
                    backgroundImage:
                        mode === "wrapped" && slideIndex === 4
                            ? "linear-gradient(to right, color-mix(in srgb, var(--accent) 14%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--accent) 14%, transparent) 1px, transparent 1px)"
                            : "radial-gradient(color-mix(in srgb, var(--text-muted) 26%, transparent) 1px, transparent 1px)",
                    backgroundSize: mode === "wrapped" && slideIndex === 4 ? "32px 32px" : "20px 20px",
                    maskImage: "radial-gradient(ellipse 80% 75% at 50% 50%, black 35%, transparent 100%)",
                    WebkitMaskImage:
                        "radial-gradient(ellipse 80% 75% at 50% 50%, black 35%, transparent 100%)",
                }}
            />

            {/* 60fps Canvas Particles, Constellations & Aurora */}
            <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />

            {/* Crisp Retina SVG Vector Art Layer */}
            {mode === "hero" ? (
                <svg
                    viewBox="0 0 400 400"
                    className="relative z-10 h-full w-full p-2"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                >
                    <defs>
                        <radialGradient id="sentinelPulseHalo" cx="50%" cy="50%" r="50%">
                            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
                            <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.06" />
                            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                        </radialGradient>
                        <linearGradient id="sentinelRoofGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                            <stop offset="0%" stopColor="var(--accent)" />
                            <stop offset="100%" stopColor="var(--status-warn)" />
                        </linearGradient>
                    </defs>

                    {/* Soft central aura */}
                    <circle cx="200" cy="200" r="142" fill="url(#sentinelPulseHalo)" />

                    {/* Concentric precision guide rings */}
                    <circle
                        cx="200"
                        cy="200"
                        r="156"
                        stroke="var(--border-strong)"
                        strokeOpacity="0.32"
                        strokeDasharray="3 6"
                        strokeWidth="1"
                    />
                    <circle
                        cx="200"
                        cy="200"
                        r="122"
                        stroke="var(--border-subtle)"
                        strokeOpacity="0.45"
                        strokeWidth="1"
                    />
                    <circle
                        cx="200"
                        cy="200"
                        r="72"
                        stroke="var(--accent)"
                        strokeOpacity="0.4"
                        strokeWidth="1.25"
                    />

                    {/* Subtle rotating dashed radar ring */}
                    <g className="origin-center animate-[spin_42s_linear_infinite]">
                        <circle
                            cx="200"
                            cy="200"
                            r="168"
                            stroke="var(--accent)"
                            strokeOpacity="0.26"
                            strokeDasharray="18 14 4 14"
                            strokeWidth="1.25"
                        />
                    </g>

                    {/* 24-Hour Data-Driven Vector Pulse Rays */}
                    {radialRays.map((ray) => {
                        const strokeColor = ray.isPeak
                            ? "var(--accent)"
                            : ray.isNight
                              ? "var(--status-warn)"
                              : "var(--accent)";
                        const opacity = ray.isPeak ? 1 : 0.35 + ray.norm * 0.58;
                        return (
                            <g key={ray.hour}>
                                <line
                                    x1={ray.x1}
                                    y1={ray.y1}
                                    x2={ray.x2}
                                    y2={ray.y2}
                                    stroke={strokeColor}
                                    strokeOpacity={opacity}
                                    strokeWidth={ray.isPeak ? 5 : 3.2}
                                    strokeLinecap="round"
                                />
                                {ray.isPeak && (
                                    <circle
                                        cx={ray.dotX}
                                        cy={ray.dotY}
                                        r="3.8"
                                        fill="var(--accent)"
                                        className="animate-pulse"
                                    />
                                )}
                            </g>
                        );
                    })}

                    {/* Cardinal Clock Markers (12A · 6A · 12P · 6P) */}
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
                        <text x="380" y="203">
                            6A
                        </text>
                        <text x="200" y="384">
                            12P
                        </text>
                        <text x="20" y="203">
                            6P
                        </text>
                    </g>

                    {/* Center Architectural Smart-Home Vector Emblem */}
                    <g transform="translate(200 200)">
                        {/* Frosted circular badge */}
                        <circle
                            cx="0"
                            cy="0"
                            r="56"
                            fill="var(--bg-surface-solid)"
                            fillOpacity="0.88"
                            stroke="var(--border-strong)"
                            strokeOpacity="0.65"
                            strokeWidth="1.25"
                        />
                        {/* Clean architectural roofline */}
                        <path
                            d="M-30 -2 L0 -27 L30 -2"
                            stroke="url(#sentinelRoofGrad)"
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        {/* House walls */}
                        <path
                            d="M-22 -7 V22 H22 V-7"
                            stroke="var(--text-primary)"
                            strokeOpacity="0.9"
                            strokeWidth="2.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        {/* Warm glowing hearth window */}
                        <rect
                            x="-9"
                            y="0"
                            width="18"
                            height="14"
                            rx="3"
                            fill="var(--accent)"
                            fillOpacity="0.22"
                            stroke="var(--accent)"
                            strokeWidth="1.8"
                        />
                        <line
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="14"
                            stroke="var(--accent)"
                            strokeOpacity="0.7"
                            strokeWidth="1.2"
                        />
                        <line
                            x1="-9"
                            y1="7"
                            x2="9"
                            y2="7"
                            stroke="var(--accent)"
                            strokeOpacity="0.7"
                            strokeWidth="1.2"
                        />
                        {/* Subtle signal arcs above roof peak */}
                        <path
                            d="M-9 -34 Q0 -41 9 -34"
                            stroke="var(--status-ok)"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeOpacity="0.85"
                        />
                        <path
                            d="M-15 -40 Q0 -50 15 -40"
                            stroke="var(--status-ok)"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeOpacity="0.45"
                        />
                    </g>
                </svg>
            ) : (
                /* Full-Bleed Kinetic Geometric Vector Backdrop for Wrapped Slides */
                <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="xMidYMid slice"
                    className="pointer-events-none relative z-10 h-full w-full opacity-55"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                >
                    <g
                        className="origin-center animate-[spin_90s_linear_infinite]"
                        style={{ transformOrigin: "500px 500px" }}
                    >
                        <circle
                            cx="500"
                            cy="500"
                            r="240"
                            stroke="var(--accent)"
                            strokeOpacity="0.24"
                            strokeDasharray="10 14"
                            strokeWidth="1.5"
                        />
                        <circle
                            cx="500"
                            cy="500"
                            r="360"
                            stroke="var(--status-ok)"
                            strokeOpacity="0.18"
                            strokeDasharray="24 18 4 18"
                            strokeWidth="1.5"
                        />
                        <circle
                            cx="500"
                            cy="500"
                            r="470"
                            stroke="var(--status-warn)"
                            strokeOpacity="0.14"
                            strokeDasharray="4 16"
                            strokeWidth="2"
                        />
                    </g>

                    {/* Slide-specific subtle geometric accent lines */}
                    {slideIndex === 0 && (
                        <g stroke="var(--accent)" strokeOpacity="0.16" strokeWidth="1.2">
                            {Array.from({ length: 12 }).map((_, idx) => {
                                const a = (idx / 12) * Math.PI * 2;
                                return (
                                    <line
                                        key={idx}
                                        x1={500 + Math.cos(a) * 180}
                                        y1={500 + Math.sin(a) * 180}
                                        x2={500 + Math.cos(a) * 490}
                                        y2={500 + Math.sin(a) * 490}
                                    />
                                );
                            })}
                        </g>
                    )}

                    {slideIndex === 2 && (
                        <g stroke="var(--status-warn)" strokeOpacity="0.22" strokeWidth="1.5">
                            <line x1="500" y1="60" x2="500" y2="940" strokeDasharray="6 10" />
                            <line x1="60" y1="500" x2="940" y2="500" strokeDasharray="6 10" />
                            <circle cx="500" cy="500" r="140" />
                            <circle cx="500" cy="500" r="300" />
                        </g>
                    )}

                    {slideIndex === 3 && (
                        <g stroke="var(--status-ok)" strokeOpacity="0.2" strokeWidth="1.8">
                            <path d="M0 360 Q 250 280 500 360 T 1000 360" />
                            <path d="M0 500 Q 250 420 500 500 T 1000 500" />
                            <path d="M0 640 Q 250 560 500 640 T 1000 640" />
                        </g>
                    )}

                    {slideIndex === 5 && (
                        <g stroke="var(--accent)" strokeOpacity="0.26" strokeWidth="1.5">
                            {Array.from({ length: 24 }).map((_, idx) => {
                                const a = (idx / 24) * Math.PI * 2;
                                const r1 = idx % 2 === 0 ? 210 : 270;
                                return (
                                    <line
                                        key={idx}
                                        x1={500 + Math.cos(a) * r1}
                                        y1={500 + Math.sin(a) * r1}
                                        x2={500 + Math.cos(a) * 495}
                                        y2={500 + Math.sin(a) * 495}
                                        strokeLinecap="round"
                                    />
                                );
                            })}
                        </g>
                    )}
                </svg>
            )}
        </div>
    );
}
