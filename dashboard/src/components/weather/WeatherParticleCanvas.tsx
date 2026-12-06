import { useEffect, useRef } from "react";

export type WeatherParticleScene =
    | "clear-day"
    | "clear-night"
    | "partly-cloudy-day"
    | "partly-cloudy-night"
    | "overcast"
    | "fog"
    | "drizzle"
    | "rain"
    | "heavy-rain"
    | "freezing-rain"
    | "snow"
    | "heavy-snow"
    | "storm";

export function resolveWeatherParticleScene(weatherCode: number, isDay: boolean): WeatherParticleScene {
    if (weatherCode >= 95) return "storm";
    if (weatherCode === 75 || weatherCode === 86) return "heavy-snow";
    if ((weatherCode >= 71 && weatherCode <= 77) || weatherCode === 85) return "snow";
    if (weatherCode === 56 || weatherCode === 57 || weatherCode === 66 || weatherCode === 67) {
        return "freezing-rain";
    }
    if (weatherCode === 65 || weatherCode === 82) return "heavy-rain";
    if (weatherCode >= 61 && weatherCode <= 64) return "rain";
    if (weatherCode === 80 || weatherCode === 81) return "rain";
    if (weatherCode >= 51 && weatherCode <= 55) return "drizzle";
    if (weatherCode === 45 || weatherCode === 48) return "fog";
    if (weatherCode === 3) return "overcast";
    if (weatherCode === 2) return isDay ? "partly-cloudy-day" : "partly-cloudy-night";
    return isDay ? "clear-day" : "clear-night";
}

interface DropParticle {
    x: number;
    y: number;
    len: number;
    speed: number;
    depth: number;
    alpha: number;
    width: number;
}

interface SplashParticle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    life: number;
    maxLife: number;
    r: number;
}

interface SnowParticle {
    x: number;
    y: number;
    r: number;
    speed: number;
    driftAmp: number;
    driftFreq: number;
    phase: number;
    depth: number;
    alpha: number;
}

interface StarParticle {
    x: number;
    y: number;
    r: number;
    baseAlpha: number;
    twinkleSpeed: number;
    phase: number;
}

interface ShootingStar {
    x: number;
    y: number;
    vx: number;
    vy: number;
    len: number;
    life: number;
    maxLife: number;
}

interface CloudPuff {
    x: number;
    y: number;
    rx: number;
    ry: number;
    speed: number;
    alpha: number;
    layer: number;
}

interface SunMote {
    x: number;
    y: number;
    r: number;
    vx: number;
    vy: number;
    phase: number;
    alpha: number;
}

interface WindStreak {
    x: number;
    y: number;
    len: number;
    speed: number;
    amp: number;
    phase: number;
    alpha: number;
}

function isLightDocumentTheme(): boolean {
    if (typeof document === "undefined") return false;
    return document.documentElement.getAttribute("data-theme") === "light";
}

/**
 * Retina-crisp HTML5 Canvas live weather particle engine.
 * Renders multi-depth rain, splashes, thunderstorms with sheet lightning, swaying bokeh snow,
 * twinkling stars + shooting stars, volumetric drifting clouds, fog ribbons, warm sunbeams/motes,
 * and wind gust streaks — pausing automatically when hidden or off-screen.
 */
export function WeatherParticleCanvas({
    weatherCode,
    isDay,
    windSpeedMph = 6,
    variant = "hero",
    className = "",
}: {
    weatherCode: number;
    isDay: boolean;
    windSpeedMph?: number;
    variant?: "hero" | "compact";
    className?: string;
}) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const scene = resolveWeatherParticleScene(weatherCode, isDay);
        const densityScale = variant === "compact" ? 0.45 : 1;
        const windFactor = Math.max(0, Math.min(2.4, (windSpeedMph || 0) / 14));
        const isBreezy = (windSpeedMph || 0) >= 16;

        const reducedMotion =
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        let width = Math.max(1, canvas.clientWidth || 320);
        let height = Math.max(1, canvas.clientHeight || 180);
        let dpr = Math.min(window.devicePixelRatio || 1, 2);

        const drops: DropParticle[] = [];
        const splashes: SplashParticle[] = [];
        const flakes: SnowParticle[] = [];
        const stars: StarParticle[] = [];
        const clouds: CloudPuff[] = [];
        const motes: SunMote[] = [];
        const windStreaks: WindStreak[] = [];
        let shootingStar: ShootingStar | null = null;
        let nextShootAt = 2.5 + Math.random() * 5;
        let lightningAlpha = 0;
        let nextLightningAt = 2.2 + Math.random() * 4.5;
        let lightningEchoPending = false;
        let elapsed = 0;

        const spawnDrop = (randomY: boolean): DropParticle => {
            const depth = 0.35 + Math.random() * 0.65;
            const isDrizzle = scene === "drizzle";
            const isHeavy = scene === "heavy-rain" || scene === "storm";
            const baseSpeed = isDrizzle ? 210 : isHeavy ? 520 : 370;
            const baseLen = isDrizzle ? 9 : isHeavy ? 22 : 16;
            return {
                x: Math.random() * (width + 120) - 40,
                y: randomY ? Math.random() * height : -20 - Math.random() * 60,
                len: baseLen * (0.65 + depth * 0.7),
                speed: baseSpeed * (0.65 + depth * 0.65),
                depth,
                alpha: (isDrizzle ? 0.24 : isHeavy ? 0.48 : 0.38) * (0.45 + depth * 0.65),
                width: isDrizzle ? 0.9 : 0.9 + depth * 0.85,
            };
        };

        const spawnFlake = (randomY: boolean): SnowParticle => {
            const depth = 0.3 + Math.random() * 0.7;
            const isHeavy = scene === "heavy-snow";
            return {
                x: Math.random() * (width + 80) - 40,
                y: randomY ? Math.random() * height : -12 - Math.random() * 35,
                r: (1.2 + depth * 2.8) * (isHeavy ? 1.15 : 1),
                speed: (22 + depth * 42) * (isHeavy ? 1.3 : 1),
                driftAmp: 12 + Math.random() * 22,
                driftFreq: 0.7 + Math.random() * 1.1,
                phase: Math.random() * Math.PI * 2,
                depth,
                alpha: 0.28 + depth * 0.56,
            };
        };

        const seedParticles = () => {
            drops.length = 0;
            splashes.length = 0;
            flakes.length = 0;
            stars.length = 0;
            clouds.length = 0;
            motes.length = 0;
            windStreaks.length = 0;

            const areaFactor = Math.max(0.55, Math.min(2.2, (width * height) / 110_000));
            const scale = areaFactor * densityScale;

            // Rain / Storm / Drizzle / Freezing Rain
            if (
                scene === "drizzle" ||
                scene === "rain" ||
                scene === "heavy-rain" ||
                scene === "freezing-rain" ||
                scene === "storm"
            ) {
                const baseCount =
                    scene === "storm" || scene === "heavy-rain"
                        ? 86
                        : scene === "drizzle"
                          ? 44
                          : 64;
                const count = Math.max(16, Math.round(baseCount * scale));
                for (let i = 0; i < count; i += 1) {
                    drops.push(spawnDrop(true));
                }
            }

            // Snow
            if (scene === "snow" || scene === "heavy-snow") {
                const baseCount = scene === "heavy-snow" ? 82 : 52;
                const count = Math.max(16, Math.round(baseCount * scale));
                for (let i = 0; i < count; i += 1) {
                    flakes.push(spawnFlake(true));
                }
            }

            // Stars (Clear Night / Partly Cloudy Night)
            if (scene === "clear-night" || scene === "partly-cloudy-night") {
                const baseCount = scene === "clear-night" ? 56 : 26;
                const count = Math.max(12, Math.round(baseCount * scale));
                for (let i = 0; i < count; i += 1) {
                    stars.push({
                        x: Math.random() * width,
                        y: Math.random() * (height * 0.82),
                        r: 0.65 + Math.random() * 1.45,
                        baseAlpha: 0.28 + Math.random() * 0.62,
                        twinkleSpeed: 0.9 + Math.random() * 2.2,
                        phase: Math.random() * Math.PI * 2,
                    });
                }
            }

            // Soft volumetric cloud / fog puffs
            if (
                scene === "partly-cloudy-day" ||
                scene === "partly-cloudy-night" ||
                scene === "overcast" ||
                scene === "fog" ||
                scene === "storm" ||
                scene === "rain" ||
                scene === "heavy-rain"
            ) {
                const puffCount =
                    scene === "fog"
                        ? 9
                        : scene === "overcast" || scene === "storm"
                          ? 8
                          : scene === "partly-cloudy-day" || scene === "partly-cloudy-night"
                            ? 6
                            : 5;
                const count = Math.max(3, Math.round(puffCount * (variant === "compact" ? 0.65 : 1)));
                for (let i = 0; i < count; i += 1) {
                    const layer = i % 2;
                    const isFog = scene === "fog";
                    clouds.push({
                        x: (width / count) * i + Math.random() * 80,
                        y: isFog
                            ? height * (0.28 + (i / count) * 0.62)
                            : height * (0.04 + (layer === 0 ? 0.14 : 0.34) + Math.random() * 0.16),
                        rx: (isFog ? 130 : 85) + Math.random() * (width * 0.24),
                        ry: (isFog ? 34 : 38) + Math.random() * 34,
                        speed: (isFog ? 7 : 10 + layer * 8) * (0.65 + windFactor * 0.55),
                        alpha:
                            scene === "fog"
                                ? 0.18 + Math.random() * 0.12
                                : scene === "overcast" || scene === "storm"
                                  ? 0.15 + Math.random() * 0.1
                                  : 0.12 + Math.random() * 0.08,
                        layer,
                    });
                }
            }

            // Warm sunlit atmospheric motes (Clear Day / Partly Cloudy Day)
            if (scene === "clear-day" || scene === "partly-cloudy-day") {
                const baseCount = scene === "clear-day" ? 30 : 16;
                const count = Math.max(8, Math.round(baseCount * scale));
                for (let i = 0; i < count; i += 1) {
                    motes.push({
                        x: Math.random() * width,
                        y: Math.random() * height,
                        r: 1.2 + Math.random() * 2.8,
                        vx: 6 + Math.random() * 14,
                        vy: -4 + Math.random() * 8,
                        phase: Math.random() * Math.PI * 2,
                        alpha: 0.18 + Math.random() * 0.34,
                    });
                }
            }

            // Wind-gust ribbons when breezy or stormy
            if (isBreezy || scene === "storm") {
                const streakCount = Math.max(3, Math.round((isBreezy ? 6 : 4) * densityScale));
                for (let i = 0; i < streakCount; i += 1) {
                    windStreaks.push({
                        x: Math.random() * width,
                        y: height * (0.14 + Math.random() * 0.72),
                        len: 55 + Math.random() * 85,
                        speed: 140 + Math.random() * 110 + windFactor * 60,
                        amp: 3 + Math.random() * 6,
                        phase: Math.random() * Math.PI * 2,
                        alpha: 0.1 + Math.random() * 0.14,
                    });
                }
            }
        };

        const resize = () => {
            const rect = canvas.getBoundingClientRect();
            const nextW = Math.max(1, Math.round(rect.width));
            const nextH = Math.max(1, Math.round(rect.height));
            const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
            const targetW = Math.round(nextW * nextDpr);
            const targetH = Math.round(nextH * nextDpr);
            if (canvas.width === targetW && canvas.height === targetH && nextW === width && nextH === height) {
                return;
            }
            width = nextW;
            height = nextH;
            dpr = nextDpr;
            canvas.width = targetW;
            canvas.height = targetH;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            seedParticles();
        };

        resize();

        const renderFrame = (dt: number) => {
            elapsed += dt;
            const light = isLightDocumentTheme();

            ctx.clearRect(0, 0, width, height);

            // 1. Clear Day volumetric sunbeams (soft diagonal golden rays from top-right)
            if (scene === "clear-day" || scene === "partly-cloudy-day") {
                const rayCount = scene === "clear-day" ? 4 : 2;
                const originX = width * 0.88;
                const originY = -height * 0.22;
                for (let i = 0; i < rayCount; i += 1) {
                    const pulse = 0.72 + 0.28 * Math.sin(elapsed * (0.45 + i * 0.17) + i * 1.4);
                    const angle = 2.02 + i * 0.19 + Math.sin(elapsed * 0.22 + i) * 0.03;
                    const rayLen = Math.max(width, height) * 1.15;
                    const spread = 0.08 + i * 0.015;
                    const x1 = originX + Math.cos(angle - spread) * rayLen;
                    const y1 = originY + Math.sin(angle - spread) * rayLen;
                    const x2 = originX + Math.cos(angle + spread) * rayLen;
                    const y2 = originY + Math.sin(angle + spread) * rayLen;

                    const grad = ctx.createLinearGradient(originX, originY, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
                    const baseAlpha = (scene === "clear-day" ? 0.13 : 0.08) * pulse * (light ? 1.15 : 1);
                    const rayRgb = light ? "234, 138, 12" : "251, 191, 36";
                    grad.addColorStop(0, `rgba(${rayRgb}, ${baseAlpha.toFixed(3)})`);
                    grad.addColorStop(0.55, `rgba(${rayRgb}, ${(baseAlpha * 0.35).toFixed(3)})`);
                    grad.addColorStop(1, `rgba(${rayRgb}, 0)`);

                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.moveTo(originX, originY);
                    ctx.lineTo(x1, y1);
                    ctx.lineTo(x2, y2);
                    ctx.closePath();
                    ctx.fill();
                }
            }

            // 2. Twinkling stars + occasional shooting star (Clear Night / Partly Cloudy Night)
            if (stars.length > 0) {
                const starRgb = light ? "71, 85, 105" : "224, 242, 254";
                for (const s of stars) {
                    const tw = 0.45 + 0.55 * Math.sin(elapsed * s.twinkleSpeed + s.phase);
                    const a = s.baseAlpha * tw;
                    ctx.fillStyle = `rgba(${starRgb}, ${a.toFixed(3)})`;
                    ctx.beginPath();
                    ctx.arc(s.x, s.y, s.r * (0.85 + 0.25 * tw), 0, Math.PI * 2);
                    ctx.fill();

                    // Subtle cross-glint on the brightest stars
                    if (s.r > 1.65 && tw > 0.78) {
                        ctx.strokeStyle = `rgba(${starRgb}, ${(a * 0.55).toFixed(3)})`;
                        ctx.lineWidth = 0.7;
                        const glint = s.r * 2.6;
                        ctx.beginPath();
                        ctx.moveTo(s.x - glint, s.y);
                        ctx.lineTo(s.x + glint, s.y);
                        ctx.moveTo(s.x, s.y - glint);
                        ctx.lineTo(s.x, s.y + glint);
                        ctx.stroke();
                    }
                }

                // Shooting star on clear night
                if (scene === "clear-night" && !reducedMotion) {
                    if (!shootingStar && elapsed >= nextShootAt) {
                        const startX = width * (0.28 + Math.random() * 0.65);
                        const startY = height * (0.06 + Math.random() * 0.28);
                        shootingStar = {
                            x: startX,
                            y: startY,
                            vx: -(240 + Math.random() * 140),
                            vy: 75 + Math.random() * 55,
                            len: 46 + Math.random() * 34,
                            life: 0,
                            maxLife: 0.55 + Math.random() * 0.3,
                        };
                        nextShootAt = elapsed + 6.5 + Math.random() * 7;
                    }
                    if (shootingStar) {
                        shootingStar.x += shootingStar.vx * dt;
                        shootingStar.y += shootingStar.vy * dt;
                        shootingStar.life += dt;
                        const t = shootingStar.life / shootingStar.maxLife;
                        if (t >= 1) {
                            shootingStar = null;
                        } else {
                            const fade = Math.sin(t * Math.PI);
                            const mag = Math.hypot(shootingStar.vx, shootingStar.vy) || 1;
                            const tx = shootingStar.x - (shootingStar.vx / mag) * shootingStar.len;
                            const ty = shootingStar.y - (shootingStar.vy / mag) * shootingStar.len;
                            const grad = ctx.createLinearGradient(shootingStar.x, shootingStar.y, tx, ty);
                            grad.addColorStop(0, `rgba(255, 255, 255, ${(0.85 * fade).toFixed(3)})`);
                            grad.addColorStop(1, "rgba(186, 230, 253, 0)");
                            ctx.strokeStyle = grad;
                            ctx.lineWidth = 1.4;
                            ctx.lineCap = "round";
                            ctx.beginPath();
                            ctx.moveTo(shootingStar.x, shootingStar.y);
                            ctx.lineTo(tx, ty);
                            ctx.stroke();
                        }
                    }
                }
            }

            // 3. Soft drifting volumetric clouds & fog layers
            if (clouds.length > 0) {
                const cloudRgb =
                    scene === "storm"
                        ? light
                            ? "71, 85, 105"
                            : "148, 163, 184"
                        : scene === "fog"
                          ? light
                              ? "100, 116, 139"
                              : "203, 213, 225"
                          : isDay
                            ? light
                                ? "100, 116, 139"
                                : "226, 232, 240"
                            : light
                              ? "71, 85, 105"
                              : "148, 163, 184";

                for (const c of clouds) {
                    c.x += c.speed * dt;
                    if (c.x - c.rx > width + 30) {
                        c.x = -c.rx - 20;
                    }
                    ctx.save();
                    ctx.translate(c.x, c.y);
                    ctx.scale(1, c.ry / c.rx);
                    const grad = ctx.createRadialGradient(0, 0, c.rx * 0.08, 0, 0, c.rx);
                    const peakA = c.alpha * (light ? 1.15 : 1);
                    grad.addColorStop(0, `rgba(${cloudRgb}, ${peakA.toFixed(3)})`);
                    grad.addColorStop(0.55, `rgba(${cloudRgb}, ${(peakA * 0.45).toFixed(3)})`);
                    grad.addColorStop(1, `rgba(${cloudRgb}, 0)`);
                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.arc(0, 0, c.rx, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.restore();
                }
            }

            // 4. Warm sunlit bokeh motes
            if (motes.length > 0) {
                const moteRgb = light ? "217, 119, 6" : "253, 224, 71";
                for (const m of motes) {
                    m.x += m.vx * dt;
                    m.y += (m.vy + Math.sin(elapsed * 0.9 + m.phase) * 5) * dt;
                    if (m.x > width + 10) m.x = -10;
                    if (m.y < -10) m.y = height + 10;
                    if (m.y > height + 10) m.y = -10;
                    const glow = 0.55 + 0.45 * Math.sin(elapsed * 1.4 + m.phase);
                    const grad = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, m.r * 2.2);
                    grad.addColorStop(0, `rgba(${moteRgb}, ${(m.alpha * glow).toFixed(3)})`);
                    grad.addColorStop(1, `rgba(${moteRgb}, 0)`);
                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.arc(m.x, m.y, m.r * 2.2, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // 5. Wind-gust stream ribbons
            if (windStreaks.length > 0) {
                const windRgb = light ? "71, 85, 105" : "203, 213, 225";
                ctx.lineCap = "round";
                for (const w of windStreaks) {
                    w.x += w.speed * dt;
                    if (w.x - w.len > width + 40) {
                        w.x = -w.len - Math.random() * 90;
                        w.y = height * (0.14 + Math.random() * 0.72);
                    }
                    const grad = ctx.createLinearGradient(w.x - w.len, w.y, w.x, w.y);
                    grad.addColorStop(0, `rgba(${windRgb}, 0)`);
                    grad.addColorStop(0.55, `rgba(${windRgb}, ${(w.alpha * (light ? 1.3 : 1)).toFixed(3)})`);
                    grad.addColorStop(1, `rgba(${windRgb}, 0)`);
                    ctx.strokeStyle = grad;
                    ctx.lineWidth = 1.15;
                    ctx.beginPath();
                    const midX = w.x - w.len * 0.5;
                    const waveY = Math.sin(elapsed * 2.2 + w.phase) * w.amp;
                    ctx.moveTo(w.x - w.len, w.y);
                    ctx.quadraticCurveTo(midX, w.y + waveY, w.x, w.y - waveY * 0.4);
                    ctx.stroke();
                }
            }

            // 6. Rain / Drizzle / Freezing Rain / Storm Drops + Impact Splashes
            if (drops.length > 0) {
                const slant = -(0.14 + windFactor * 0.22);
                const rainRgb =
                    scene === "freezing-rain"
                        ? light
                            ? "14, 116, 144"
                            : "165, 243, 252"
                        : scene === "storm"
                          ? light
                              ? "30, 64, 175"
                              : "125, 211, 252"
                          : light
                            ? "2, 132, 199"
                            : "56, 189, 248";

                ctx.lineCap = "round";
                for (const d of drops) {
                    const dy = d.speed * dt;
                    const dx = dy * slant;
                    d.x += dx;
                    d.y += dy;

                    if (d.y > height + 10) {
                        // Spawn occasional delicate splash droplet along the bottom rim
                        if (
                            !reducedMotion &&
                            variant === "hero" &&
                            d.depth > 0.65 &&
                            splashes.length < 22 &&
                            Math.random() < (scene === "heavy-rain" || scene === "storm" ? 0.35 : 0.18)
                        ) {
                            for (let k = 0; k < 2; k += 1) {
                                splashes.push({
                                    x: d.x,
                                    y: height - 2,
                                    vx: (Math.random() - 0.5) * 48,
                                    vy: -(24 + Math.random() * 34),
                                    life: 0,
                                    maxLife: 0.24 + Math.random() * 0.16,
                                    r: 0.8 + Math.random() * 0.8,
                                });
                            }
                        }
                        d.y = -d.len - Math.random() * 35;
                        d.x = Math.random() * (width + 120) - 40;
                    } else if (d.x < -60) {
                        d.x = width + 40;
                    }

                    const tailX = d.x - d.len * slant;
                    const tailY = d.y - d.len;
                    const grad = ctx.createLinearGradient(tailX, tailY, d.x, d.y);
                    const headA = Math.min(0.85, d.alpha * (light ? 1.25 : 1.1));
                    grad.addColorStop(0, `rgba(${rainRgb}, 0)`);
                    grad.addColorStop(1, `rgba(${rainRgb}, ${headA.toFixed(3)})`);

                    ctx.strokeStyle = grad;
                    ctx.lineWidth = d.width;
                    ctx.beginPath();
                    ctx.moveTo(tailX, tailY);
                    ctx.lineTo(d.x, d.y);
                    ctx.stroke();
                }

                // Render bottom splash rebounds
                for (let i = splashes.length - 1; i >= 0; i -= 1) {
                    const sp = splashes[i]!;
                    sp.life += dt;
                    if (sp.life >= sp.maxLife) {
                        splashes.splice(i, 1);
                        continue;
                    }
                    sp.vy += 170 * dt;
                    sp.x += sp.vx * dt;
                    sp.y += sp.vy * dt;
                    const a = (1 - sp.life / sp.maxLife) * 0.52;
                    ctx.fillStyle = `rgba(${rainRgb}, ${a.toFixed(3)})`;
                    ctx.beginPath();
                    ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // 7. Swaying multi-depth bokeh snow
            if (flakes.length > 0) {
                const snowRgb = light ? "100, 116, 139" : "224, 242, 254";
                for (const f of flakes) {
                    f.y += f.speed * dt;
                    const sway = Math.cos(elapsed * f.driftFreq + f.phase) * f.driftAmp;
                    f.x += (sway + windFactor * 18) * dt;
                    if (f.y > height + 10) {
                        f.y = -8 - Math.random() * 20;
                        f.x = Math.random() * (width + 60) - 30;
                    }
                    if (f.x > width + 20) f.x = -12;
                    if (f.x < -20) f.x = width + 12;

                    const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 1.45);
                    const peakA = Math.min(0.9, f.alpha * (light ? 0.95 : 1));
                    grad.addColorStop(0, `rgba(${snowRgb}, ${peakA.toFixed(3)})`);
                    grad.addColorStop(0.55, `rgba(${snowRgb}, ${(peakA * 0.5).toFixed(3)})`);
                    grad.addColorStop(1, `rgba(${snowRgb}, 0)`);
                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.arc(f.x, f.y, f.r * 1.45, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // 8. Thunderstorm sheet lightning (subtle atmospheric flash + secondary echo)
            if (scene === "storm" && !reducedMotion) {
                if (elapsed >= nextLightningAt) {
                    lightningAlpha = 0.24 + Math.random() * 0.14;
                    lightningEchoPending = Math.random() < 0.6;
                    nextLightningAt = elapsed + (lightningEchoPending ? 0.16 : 4.2 + Math.random() * 5.5);
                }
                if (lightningAlpha > 0.005) {
                    const grad = ctx.createRadialGradient(
                        width * 0.65,
                        height * 0.15,
                        10,
                        width * 0.65,
                        height * 0.25,
                        Math.max(width, height) * 0.85,
                    );
                    grad.addColorStop(0, `rgba(233, 213, 255, ${(lightningAlpha * 1.1).toFixed(3)})`);
                    grad.addColorStop(0.5, `rgba(192, 132, 252, ${(lightningAlpha * 0.45).toFixed(3)})`);
                    grad.addColorStop(1, "rgba(168, 85, 247, 0)");
                    ctx.fillStyle = grad;
                    ctx.fillRect(0, 0, width, height);
                    lightningAlpha = Math.max(0, lightningAlpha - dt * 1.65);
                    if (lightningEchoPending && lightningAlpha <= 0.01) {
                        lightningEchoPending = false;
                        nextLightningAt = elapsed + 4.5 + Math.random() * 5.5;
                    }
                }
            }
        };

        // Always render one crisp frame immediately (covers reduced-motion too)
        renderFrame(0.016);
        if (reducedMotion) {
            return;
        }

        let rafId: number | null = null;
        let lastTime = performance.now();
        let isVisible = true;

        const tick = (now: number) => {
            if (!isVisible || document.hidden) {
                rafId = null;
                return;
            }
            const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
            lastTime = now;
            renderFrame(dt);
            rafId = window.requestAnimationFrame(tick);
        };

        const startLoop = () => {
            if (rafId === null && isVisible && !document.hidden) {
                lastTime = performance.now();
                rafId = window.requestAnimationFrame(tick);
            }
        };

        const stopLoop = () => {
            if (rafId !== null) {
                window.cancelAnimationFrame(rafId);
                rafId = null;
            }
        };

        const onVisibility = () => {
            if (document.hidden) {
                stopLoop();
            } else {
                startLoop();
            }
        };

        document.addEventListener("visibilitychange", onVisibility);

        let ro: ResizeObserver | null = null;
        if (typeof ResizeObserver !== "undefined") {
            ro = new ResizeObserver(() => resize());
            ro.observe(canvas);
        }

        let io: IntersectionObserver | null = null;
        if (typeof IntersectionObserver !== "undefined") {
            io = new IntersectionObserver(
                (entries) => {
                    isVisible = Boolean(entries[0]?.isIntersecting);
                    if (isVisible) startLoop();
                    else stopLoop();
                },
                { threshold: 0.02 },
            );
            io.observe(canvas);
        }

        startLoop();

        return () => {
            stopLoop();
            document.removeEventListener("visibilitychange", onVisibility);
            ro?.disconnect();
            io?.disconnect();
        };
    }, [weatherCode, isDay, windSpeedMph, variant]);

    return (
        <canvas
            ref={canvasRef}
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
        />
    );
}

/**
 * Live Canvas particle atmospheric backdrop for Weather cards (Hero & Dashboard).
 * Replaces static SVG weather strokes with real-time rain, snow, lightning, twinkling stars,
 * drifting volumetric clouds, sunbeams, fog, and wind gusts.
 */
export function WeatherHeroAtmosphere({
    weatherCode,
    isDay,
    windSpeedMph = 6,
    variant = "hero",
}: {
    weatherCode: number;
    isDay: boolean;
    windSpeedMph?: number;
    variant?: "hero" | "compact";
}) {
    const scene = resolveWeatherParticleScene(weatherCode, isDay);

    const glowColor =
        scene === "storm"
            ? "rgba(168, 85, 247, 0.34)"
            : scene === "rain" || scene === "heavy-rain" || scene === "drizzle" || scene === "freezing-rain"
              ? "rgba(56, 189, 248, 0.30)"
              : scene === "snow" || scene === "heavy-snow"
                ? "rgba(186, 230, 253, 0.30)"
                : scene === "fog" || scene === "overcast"
                  ? "rgba(148, 163, 184, 0.24)"
                  : !isDay
                    ? "rgba(99, 102, 241, 0.32)"
                    : "var(--accent)";

    const secondaryGlow =
        scene === "clear-day" || scene === "partly-cloudy-day"
            ? "rgba(251, 191, 36, 0.16)"
            : scene === "clear-night" || scene === "partly-cloudy-night"
              ? "rgba(56, 189, 248, 0.16)"
              : "var(--status-info)";

    return (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            <div
                className={`absolute rounded-full opacity-30 blur-3xl transition-colors duration-700 ${
                    variant === "compact"
                        ? "-top-12 -right-10 h-40 w-40"
                        : "-top-24 -right-20 h-80 w-80"
                }`}
                style={{
                    background: `radial-gradient(circle, ${glowColor} 0%, transparent 72%)`,
                }}
            />
            <div
                className={`absolute rounded-full opacity-15 blur-3xl transition-colors duration-700 ${
                    variant === "compact"
                        ? "-bottom-12 -left-10 h-32 w-32"
                        : "-bottom-24 -left-16 h-56 w-56"
                }`}
                style={{
                    background: `radial-gradient(circle, ${secondaryGlow} 0%, transparent 72%)`,
                }}
            />
            <WeatherParticleCanvas
                weatherCode={weatherCode}
                isDay={isDay}
                windSpeedMph={windSpeedMph}
                variant={variant}
            />
        </div>
    );
}
