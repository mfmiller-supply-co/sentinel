import { useEffect, useRef } from "react";

export type TvAmbientMood = "golf" | "sports" | "ambient";

interface TvAmbientBackdropProps {
    mood: TvAmbientMood;
}

interface Particle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    r: number;
    alpha: number;
    phase: number;
}

function readCssVar(el: HTMLElement, name: string, fallback: string): string {
    const val = window.getComputedStyle(el).getPropertyValue(name).trim();
    return val || fallback;
}

/**
 * Smooth, low-CPU living-room ambient backdrop:
 * - 3 slow-orbiting luminous aurora washes read from CSS tokens (`--tv-aurora-1..3`)
 * - 32 soft drifting depth particles read from `--tv-particle-rgb`
 * - Automatically pauses on frame 1 when `prefers-reduced-motion: reduce` is active
 */
export function TvAmbientBackdrop({ mood }: TvAmbientBackdropProps) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        const host = canvas.closest(".sentinel-tv-studio") as HTMLElement | null;
        if (host) {
            host.dataset.tvMood = mood;
        }
        const readColors = () => {
            const target = host ?? canvas;
            return {
                bg: readCssVar(target, "--tv-bg", "rgb(8, 10, 15)"),
                c1: readCssVar(target, "--tv-aurora-1", "36, 99, 82"),
                c2: readCssVar(target, "--tv-aurora-2", "34, 62, 118"),
                c3: readCssVar(target, "--tv-aurora-3", "84, 58, 118"),
                particle: readCssVar(target, "--tv-particle-rgb", "226, 236, 245"),
            };
        };

        let width = 1280;
        let height = 720;
        const resize = () => {
            const rect = canvas.getBoundingClientRect();
            const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
            width = Math.max(320, Math.floor(rect.width));
            height = Math.max(240, Math.floor(rect.height));
            canvas.width = Math.floor(width * dpr);
            canvas.height = Math.floor(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        resize();
        window.addEventListener("resize", resize);

        // Deterministic gentle particle distribution (avoids harsh pops on layout switch)
        const particles: Particle[] = Array.from({ length: 34 }, (_, idx) => {
            const seed = (idx * 2654435761) >>> 0;
            const randA = (seed & 0xffff) / 0xffff;
            const randB = ((seed >>> 16) & 0xffff) / 0xffff;
            return {
                x: randA * width,
                y: randB * height,
                vx: (randA - 0.5) * 0.22,
                vy: -0.08 - randB * 0.24,
                r: 1.4 + randA * 3.8,
                alpha: 0.12 + randB * 0.34,
                phase: idx * 0.7,
            };
        });

        let raf = 0;
        let t = 0;
        let colors = readColors();

        const drawFrame = () => {
            ctx.fillStyle = colors.bg;
            ctx.fillRect(0, 0, width, height);

            // Three slow, drifting aurora gradient washes
            const blobs = [
                {
                    cx: width * (0.24 + 0.14 * Math.sin(t * 0.00028)),
                    cy: height * (0.26 + 0.16 * Math.cos(t * 0.00022)),
                    rad: Math.max(width, height) * 0.58,
                    rgb: colors.c1,
                    alpha: 0.34,
                },
                {
                    cx: width * (0.76 + 0.14 * Math.cos(t * 0.00024)),
                    cy: height * (0.34 + 0.18 * Math.sin(t * 0.00031)),
                    rad: Math.max(width, height) * 0.54,
                    rgb: colors.c2,
                    alpha: 0.3,
                },
                {
                    cx: width * (0.52 + 0.18 * Math.sin(t * 0.00019 + 1.7)),
                    cy: height * (0.82 + 0.12 * Math.cos(t * 0.00025)),
                    rad: Math.max(width, height) * 0.52,
                    rgb: colors.c3,
                    alpha: 0.24,
                },
            ];

            for (const b of blobs) {
                const grad = ctx.createRadialGradient(b.cx, b.cy, 0, b.cx, b.cy, b.rad);
                grad.addColorStop(0, `rgba(${b.rgb}, ${b.alpha})`);
                grad.addColorStop(0.55, `rgba(${b.rgb}, ${b.alpha * 0.35})`);
                grad.addColorStop(1, `rgba(${b.rgb}, 0)`);
                ctx.fillStyle = grad;
                ctx.fillRect(0, 0, width, height);
            }

            // Soft drifting depth bokeh / dust particles
            for (const p of particles) {
                if (!reducedMotion) {
                    p.x += p.vx + Math.sin(t * 0.0006 + p.phase) * 0.12;
                    p.y += p.vy;
                    if (p.y < -20) {
                        p.y = height + 20;
                        p.x = (p.x + width * 0.37) % width;
                    }
                    if (p.x < -20) p.x = width + 20;
                    if (p.x > width + 20) p.x = -20;
                }
                const pulse = 0.72 + 0.28 * Math.sin(t * 0.0012 + p.phase);
                const a = p.alpha * pulse;
                const pGrad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3.2);
                pGrad.addColorStop(0, `rgba(${colors.particle}, ${a})`);
                pGrad.addColorStop(0.45, `rgba(${colors.particle}, ${a * 0.35})`);
                pGrad.addColorStop(1, `rgba(${colors.particle}, 0)`);
                ctx.fillStyle = pGrad;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 3.2, 0, Math.PI * 2);
                ctx.fill();
            }
        };

        const loop = (now: number) => {
            t = now;
            drawFrame();
            if (!reducedMotion) {
                raf = window.requestAnimationFrame(loop);
            }
        };

        // Re-read tokens once the mood attribute settles
        colors = readColors();
        raf = window.requestAnimationFrame(loop);

        return () => {
            window.cancelAnimationFrame(raf);
            window.removeEventListener("resize", resize);
        };
    }, [mood]);

    return (
        <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
        />
    );
}
