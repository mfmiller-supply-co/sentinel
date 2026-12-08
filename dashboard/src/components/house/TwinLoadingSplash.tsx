import { useEffect, useState } from "react";

export interface TwinLoadingSplashProps {
    /** True once the 3D engine has loaded initial visible meshes and rendered the first complete frame */
    ready: boolean;
    /** Streaming progress from TwinEngine (`null` while manifest/scene metadata is still loading) */
    progress: { loaded: number; total: number } | null;
    /** Optional house/release label shown subtly under the heading */
    subtitle?: string | null;
}

const SVG_DOT_MASK =
    "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 22 22'%3E%3Ccircle cx='11' cy='11' r='1.1' fill='black'/%3E%3C/svg%3E\")";

export function describeTwinLoadStage(
    progress: { loaded: number; total: number } | null,
    ready: boolean,
): { pct: number | null; label: string } {
    if (ready) {
        return { pct: 100, label: "3D Digital Twin ready" };
    }
    if (!progress || progress.total <= 0) {
        return { pct: null, label: "Loading house blueprint…" };
    }
    const pct = Math.max(0, Math.min(100, Math.round((progress.loaded / progress.total) * 100)));
    if (pct < 25) {
        return { pct, label: "Streaming terrain & exterior structure…" };
    }
    if (pct < 65) {
        return { pct, label: "Assembling rooms, trees & fixtures…" };
    }
    if (pct < 96) {
        return { pct, label: "Syncing lighting & smart devices…" };
    }
    return { pct, label: "Finalizing shadows & first frame…" };
}

/**
 * Full-viewport themed 3D splash overlay shown while the Digital Twin streams its
 * initial geometry so the user gets a cohesive, instant reveal instead of watching
 * individual meshes chunk in piece by piece.
 *
 * Uses pure GPU-composited CSS 3D transforms (zero extra WebGL context) and inherits
 * every active Sentinel theme/skin token automatically.
 */
export function TwinLoadingSplash({ ready, progress, subtitle }: TwinLoadingSplashProps) {
    const [unmounted, setUnmounted] = useState(false);

    useEffect(() => {
        if (!ready) return;
        const timer = window.setTimeout(() => setUnmounted(true), 460);
        return () => window.clearTimeout(timer);
    }, [ready]);

    if (unmounted) return null;

    const { pct, label } = describeTwinLoadStage(progress, ready);

    const wallStyle = {
        background:
            "linear-gradient(180deg, color-mix(in srgb, var(--accent) 18%, transparent) 0%, color-mix(in srgb, var(--accent) 6%, transparent) 100%)",
        border: "1.5px solid color-mix(in srgb, var(--accent) 72%, transparent)",
        boxShadow: "inset 0 0 18px color-mix(in srgb, var(--accent) 14%, transparent)",
    } as const;

    const roofStyle = {
        background:
            "linear-gradient(180deg, color-mix(in srgb, var(--accent) 26%, transparent) 0%, color-mix(in srgb, var(--accent) 10%, transparent) 100%)",
        border: "1.5px solid color-mix(in srgb, var(--accent) 82%, transparent)",
        boxShadow: "inset 0 0 14px color-mix(in srgb, var(--accent) 18%, transparent)",
    } as const;

    return (
        <div
            role="status"
            aria-live="polite"
            aria-busy={!ready}
            data-ready={ready ? "true" : "false"}
            className={`absolute inset-0 z-40 flex flex-col items-center justify-center overflow-hidden bg-[var(--bg-canvas)] px-6 text-[var(--text-primary)] transition-all duration-400 ease-out ${
                ready ? "pointer-events-none scale-[1.025] opacity-0" : "opacity-100"
            }`}
        >
            {/* Ambient radial aura matching the active Sentinel theme */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1/2 h-[440px] w-[440px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-[0.16] blur-[110px]"
                style={{ background: "var(--accent)" }}
            />

            {/* Crisp vector dot-matrix backdrop (mirrors Sentinel boot splash) */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                    backgroundImage:
                        "radial-gradient(circle at 50% 46%, color-mix(in srgb, var(--text-muted) 28%, transparent) 0%, color-mix(in srgb, var(--text-muted) 14%, transparent) 58%, color-mix(in srgb, var(--text-muted) 4%, transparent) 100%)",
                    maskImage: SVG_DOT_MASK,
                    WebkitMaskImage: SVG_DOT_MASK,
                    maskSize: "22px 22px",
                    WebkitMaskSize: "22px 22px",
                    maskPosition: "center center",
                    WebkitMaskPosition: "center center",
                    maskRepeat: "repeat",
                    WebkitMaskRepeat: "repeat",
                }}
            />
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                    backgroundImage:
                        "radial-gradient(circle at 50% 46%, color-mix(in srgb, var(--accent) 92%, transparent) 0%, color-mix(in srgb, var(--accent) 36%, transparent) 32%, transparent 64%)",
                    maskImage: SVG_DOT_MASK,
                    WebkitMaskImage: SVG_DOT_MASK,
                    maskSize: "22px 22px",
                    WebkitMaskSize: "22px 22px",
                    maskPosition: "center center",
                    WebkitMaskPosition: "center center",
                    maskRepeat: "repeat",
                    WebkitMaskRepeat: "repeat",
                }}
            />

            {/* Centerpiece: Animated 3D Isometric Architectural Wireframe House */}
            <div className="relative flex flex-col items-center text-center">
                <div
                    aria-hidden="true"
                    className="twin-splash-stage relative flex h-52 w-52 items-center justify-center sm:h-56 sm:w-56"
                >
                    {/* Subtle orbital telemetry compass ring */}
                    <svg
                        viewBox="0 0 220 220"
                        className="sentinel-orbit pointer-events-none absolute inset-0 h-full w-full opacity-45"
                        style={{ animationDuration: "28s" }}
                    >
                        <circle
                            cx="110"
                            cy="110"
                            r="102"
                            fill="none"
                            stroke="var(--accent)"
                            strokeWidth="1"
                            strokeDasharray="4 7"
                            opacity="0.55"
                        />
                        <circle
                            cx="110"
                            cy="110"
                            r="88"
                            fill="none"
                            stroke="var(--border-strong)"
                            strokeWidth="0.75"
                            opacity="0.45"
                        />
                        <path
                            d="M110 4v8M110 208v8M4 110h8M208 110h8"
                            stroke="var(--accent)"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                        />
                    </svg>

                    {/* Gentle vertical hover + true CSS 3D rotating house prism */}
                    <div className="twin-splash-float relative flex h-44 w-44 items-center justify-center">
                        <div className="twin-splash-diorama relative h-[156px] w-[156px]">
                            {/* Ground blueprint plate */}
                            <div
                                className="absolute top-1/2 left-1/2 h-[146px] w-[146px] rounded-2xl"
                                style={{
                                    transform: "translate(-50%, -50%) translateZ(0px)",
                                    border: "1px solid color-mix(in srgb, var(--accent) 34%, transparent)",
                                    backgroundImage:
                                        "linear-gradient(to right, color-mix(in srgb, var(--accent) 16%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--accent) 16%, transparent) 1px, transparent 1px)",
                                    backgroundSize: "18px 18px",
                                    backgroundColor: "color-mix(in srgb, var(--bg-surface) 38%, transparent)",
                                    boxShadow: "0 0 28px color-mix(in srgb, var(--accent) 16%, transparent)",
                                }}
                            />

                            {/* Foundation slab */}
                            <div
                                className="absolute top-1/2 left-1/2 h-[68px] w-[92px]"
                                style={{
                                    transform: "translate(-50%, -50%) translateZ(1px)",
                                    background: "color-mix(in srgb, var(--accent) 22%, transparent)",
                                    border: "1px solid color-mix(in srgb, var(--accent) 60%, transparent)",
                                }}
                            />

                            {/* Front architectural wall (with glowing door & window cutouts) */}
                            <div
                                className="absolute top-1/2 left-1/2 flex h-[44px] w-[92px] items-end justify-center gap-2.5 pb-0.5"
                                style={{
                                    ...wallStyle,
                                    transform:
                                        "translate(-50%, -50%) translate3d(0px, 34px, 22px) rotateX(-90deg)",
                                }}
                            >
                                <div
                                    className="mb-3 h-[14px] w-[16px] rounded-[2px]"
                                    style={{
                                        border: "1px solid color-mix(in srgb, var(--accent) 85%, transparent)",
                                        background: "color-mix(in srgb, var(--accent) 28%, transparent)",
                                    }}
                                />
                                <div
                                    className="h-[24px] w-[14px] rounded-t-[2px]"
                                    style={{
                                        border: "1px solid color-mix(in srgb, var(--accent) 90%, transparent)",
                                        borderBottom: "none",
                                        background: "color-mix(in srgb, var(--accent) 36%, transparent)",
                                    }}
                                />
                                <div
                                    className="mb-3 h-[14px] w-[16px] rounded-[2px]"
                                    style={{
                                        border: "1px solid color-mix(in srgb, var(--accent) 85%, transparent)",
                                        background: "color-mix(in srgb, var(--accent) 28%, transparent)",
                                    }}
                                />
                            </div>

                            {/* Back wall */}
                            <div
                                className="absolute top-1/2 left-1/2 flex h-[44px] w-[92px] items-center justify-around px-3"
                                style={{
                                    ...wallStyle,
                                    transform:
                                        "translate(-50%, -50%) translate3d(0px, -34px, 22px) rotateX(-90deg)",
                                }}
                            >
                                <div
                                    className="h-[14px] w-[20px] rounded-[2px]"
                                    style={{
                                        border: "1px solid color-mix(in srgb, var(--accent) 70%, transparent)",
                                        background: "color-mix(in srgb, var(--accent) 20%, transparent)",
                                    }}
                                />
                                <div
                                    className="h-[14px] w-[20px] rounded-[2px]"
                                    style={{
                                        border: "1px solid color-mix(in srgb, var(--accent) 70%, transparent)",
                                        background: "color-mix(in srgb, var(--accent) 20%, transparent)",
                                    }}
                                />
                            </div>

                            {/* Left wall */}
                            <div
                                className="absolute top-1/2 left-1/2 h-[44px] w-[68px]"
                                style={{
                                    ...wallStyle,
                                    transform:
                                        "translate(-50%, -50%) translate3d(-46px, 0px, 22px) rotateZ(90deg) rotateX(-90deg)",
                                }}
                            />

                            {/* Right wall */}
                            <div
                                className="absolute top-1/2 left-1/2 h-[44px] w-[68px]"
                                style={{
                                    ...wallStyle,
                                    transform:
                                        "translate(-50%, -50%) translate3d(46px, 0px, 22px) rotateZ(90deg) rotateX(-90deg)",
                                }}
                            />

                            {/* Left & Right gable triangles */}
                            {([-46, 46] as const).map((xPos) => (
                                <svg
                                    key={xPos}
                                    viewBox="0 0 68 26"
                                    className="absolute top-1/2 left-1/2 h-[26px] w-[68px] overflow-visible"
                                    style={{
                                        transform: `translate(-50%, -50%) translate3d(${xPos}px, 0px, 57px) rotateZ(90deg) rotateX(-90deg)`,
                                    }}
                                >
                                    <polygon
                                        points="34,0 68,26 0,26"
                                        fill="color-mix(in srgb, var(--accent) 15%, transparent)"
                                        stroke="color-mix(in srgb, var(--accent) 76%, transparent)"
                                        strokeWidth="1.5"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                            ))}

                            {/* Front pitched roof slope */}
                            <div
                                className="absolute top-1/2 left-1/2 h-[47px] w-[98px]"
                                style={{
                                    ...roofStyle,
                                    transform:
                                        "translate(-50%, -50%) translate3d(0px, 18.6px, 55.8px) rotateX(-37.4deg)",
                                }}
                            />

                            {/* Back pitched roof slope */}
                            <div
                                className="absolute top-1/2 left-1/2 h-[47px] w-[98px]"
                                style={{
                                    ...roofStyle,
                                    transform:
                                        "translate(-50%, -50%) translate3d(0px, -18.6px, 55.8px) rotateX(37.4deg)",
                                }}
                            />

                            {/* Holographic vertical blueprint scan ring */}
                            <div
                                className="twin-splash-scan-plane absolute top-1/2 left-1/2 h-[96px] w-[118px] rounded-lg"
                                style={{
                                    marginLeft: "-59px",
                                    marginTop: "-48px",
                                    border: "1.5px solid var(--accent)",
                                    boxShadow:
                                        "0 0 14px color-mix(in srgb, var(--accent) 65%, transparent), inset 0 0 12px color-mix(in srgb, var(--accent) 25%, transparent)",
                                }}
                            />
                        </div>
                    </div>
                </div>

                {/* Themed typography & progress bar */}
                <div className="mt-1 inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 py-1 font-mono text-[10px] font-semibold tracking-[0.2em] uppercase text-[var(--accent)] shadow-xs backdrop-blur-md">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                    <span>3D Digital Twin</span>
                </div>

                <h2 className="mt-3 text-lg font-semibold tracking-tight text-[var(--text-primary)] sm:text-xl">
                    Preparing House Model
                </h2>
                {subtitle && <p className="mt-0.5 text-xs text-[var(--text-muted)]">{subtitle}</p>}

                {/* Progress bar (determinate during GLB streaming, smooth shimmer while fetching blueprint JSON) */}
                <div className="mt-5 w-60 max-w-[78vw] space-y-2">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)] ring-1 ring-[var(--border-subtle)]/70">
                        {pct !== null ? (
                            <div
                                className="relative h-full overflow-hidden rounded-full bg-[var(--accent)] transition-[width] duration-200 ease-out"
                                style={{ width: `${Math.max(4, pct)}%` }}
                            >
                                <div className="sentinel-glass-sheen absolute inset-0 opacity-60" />
                            </div>
                        ) : (
                            <div className="sentinel-progress-bar h-full w-1/2 rounded-full bg-[var(--accent)]" />
                        )}
                    </div>

                    <div className="flex items-center justify-between gap-3 text-[11.5px]">
                        <span className="truncate text-[var(--text-secondary)]">{label}</span>
                        {pct !== null && (
                            <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                                {pct}%
                            </span>
                        )}
                    </div>

                    {progress && progress.total > 0 && !ready && (
                        <div className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                            {progress.loaded} / {progress.total} 3D assets loaded
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
