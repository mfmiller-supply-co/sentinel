import { useState } from "react";
import {
    AlertTriangle,
    Check,
    ChevronDown,
    ChevronRight,
    Compass,
    Copy,
    Home,
    RefreshCw,
    WifiOff,
} from "lucide-react";
import { SentinelLogo } from "./SentinelLogo";

/**
 * Full-screen architectural boot splash shown while Sentinel verifies session
 * and initializes the local control plane.
 */
export function BootLoadingScreen({ status = "Connecting to local control plane…" }: { status?: string }) {
    const svgDotMask =
        "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 22 22'%3E%3Ccircle cx='11' cy='11' r='1.1' fill='black'/%3E%3C/svg%3E\")";

    return (
        <div className="safe-pt safe-pb relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-[var(--bg-canvas)] px-6 text-[var(--text-primary)]">
            {/* Ambient radial glow + crisp vector SVG dot matrix matching #sentinel-splash */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1/2 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-[0.14] blur-[110px]"
                style={{ background: "var(--accent)" }}
            />
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                    backgroundImage:
                        "radial-gradient(circle at 50% 48%, color-mix(in srgb, var(--text-muted) 30%, transparent) 0%, color-mix(in srgb, var(--text-muted) 16%, transparent) 58%, color-mix(in srgb, var(--text-muted) 5%, transparent) 100%)",
                    maskImage: svgDotMask,
                    WebkitMaskImage: svgDotMask,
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
                        "radial-gradient(circle at 50% 48%, color-mix(in srgb, var(--accent) 95%, transparent) 0%, color-mix(in srgb, var(--accent) 42%, transparent) 34%, transparent 66%)",
                    maskImage: svgDotMask,
                    WebkitMaskImage: svgDotMask,
                    maskSize: "22px 22px",
                    WebkitMaskSize: "22px 22px",
                    maskPosition: "center center",
                    WebkitMaskPosition: "center center",
                    maskRepeat: "repeat",
                    WebkitMaskRepeat: "repeat",
                }}
            />

            <div className="relative flex flex-col items-center text-center">
                <SentinelLogo size={76} animated />

                <h1 className="mt-5 text-[24px] font-semibold tracking-tight text-[var(--text-primary)]">
                    Sentinel
                </h1>
                <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.2em] text-[var(--text-muted)]">
                    Household Control Plane
                </p>

                {/* Indeterminate shimmer bar */}
                <div className="mt-7 h-1 w-48 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                    <div className="sentinel-progress-bar h-full w-1/2 rounded-full bg-[var(--accent)]" />
                </div>

                <p className="mt-3.5 text-[13px] text-[var(--text-secondary)]">{status}</p>
            </div>
        </div>
    );
}

/**
 * Architectural page-level skeleton used by React Suspense, TanStack Router
 * pending transitions, and initial workspace loading.
 */
export function RouteSkeleton({ label }: { label?: string }) {
    return (
        <div
            role="status"
            aria-label={label ?? "Loading view"}
            className="mx-auto w-full max-w-[1600px] space-y-5"
        >
            {/* Header shimmer */}
            <div className="flex items-center justify-between gap-4">
                <div className="space-y-2">
                    <div className="sentinel-shimmer h-7 w-48 rounded-xl" />
                    <div className="sentinel-shimmer h-4 w-72 max-w-[65vw] rounded-lg opacity-75" />
                </div>
                <div className="hidden items-center gap-2 sm:flex">
                    <div className="sentinel-shimmer h-10 w-24 rounded-xl" />
                    <div className="sentinel-shimmer h-10 w-28 rounded-xl" />
                </div>
            </div>

            {/* Metric strip shimmer */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {[0, 1, 2, 3].map((idx) => (
                    <div key={idx} className="sentinel-surface-card space-y-2.5 rounded-2xl p-4">
                        <div className="sentinel-shimmer h-3 w-20 rounded" />
                        <div className="sentinel-shimmer h-7 w-28 rounded-lg" />
                        <div className="sentinel-shimmer h-3 w-24 rounded opacity-70" />
                    </div>
                ))}
            </div>

            {/* Primary surface cards shimmer */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="sentinel-surface-card space-y-4 rounded-2xl p-5 lg:col-span-7">
                    <div className="flex items-center gap-2.5">
                        <div className="sentinel-shimmer h-7 w-7 rounded-lg" />
                        <div className="sentinel-shimmer h-4 w-36 rounded" />
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {[0, 1, 2, 3, 4, 5].map((idx) => (
                            <div key={idx} className="sentinel-shimmer h-20 rounded-xl" />
                        ))}
                    </div>
                </div>

                <div className="sentinel-surface-card space-y-4 rounded-2xl p-5 lg:col-span-5">
                    <div className="flex items-center gap-2.5">
                        <div className="sentinel-shimmer h-7 w-7 rounded-lg" />
                        <div className="sentinel-shimmer h-4 w-32 rounded" />
                    </div>
                    <div className="space-y-3">
                        {[0, 1, 2, 3].map((idx) => (
                            <div key={idx} className="sentinel-shimmer h-11 rounded-xl" />
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}

/**
 * 16:9 cinema tile skeleton for the Security / Cameras wall.
 */
export function CameraWallSkeleton({ count = 4 }: { count?: number }) {
    return (
        <div
            role="status"
            aria-label="Loading cameras"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-4"
        >
            {Array.from({ length: count }).map((_, idx) => (
                <div
                    key={idx}
                    className="relative aspect-video overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                    <div className="sentinel-shimmer h-full w-full" />
                    <div className="absolute inset-x-3.5 bottom-3 flex items-center justify-between">
                        <div className="sentinel-shimmer h-4 w-32 rounded-full" />
                        <div className="sentinel-shimmer h-7 w-20 rounded-full" />
                    </div>
                </div>
            ))}
        </div>
    );
}

/**
 * Production-grade error surface for React error boundaries, TanStack Router
 * failures, and offline/connection-lost states.
 */
export function ErrorSurface({
    kind = "surface",
    title,
    description,
    retryLabel,
    error,
    fullScreen = false,
    onRetry,
    onGoHome,
}: {
    kind?: "offline" | "surface" | "not_found";
    title?: string;
    description?: string;
    retryLabel?: string;
    error?: unknown;
    fullScreen?: boolean;
    onRetry?: () => void;
    onGoHome?: () => void;
}) {
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [copied, setCopied] = useState(false);

    const isOffline = kind === "offline";
    const isNotFound = kind === "not_found";

    const badgeText = isOffline ? "CONNECTION LOST" : isNotFound ? "404 · NOT FOUND" : "SURFACE FAULT";

    const heading =
        title ??
        (isOffline
            ? "Unable to reach Sentinel"
            : isNotFound
              ? "That surface doesn't exist"
              : "Something went sideways");

    const subtitle =
        description ??
        (isOffline
            ? "Sentinel's local backend didn't respond. Check that the server is running on your LAN and try again."
            : isNotFound
              ? "The path you opened doesn't match an active Sentinel route."
              : "This view hit an unexpected runtime error. Your household data and background services are unaffected.");

    const rawDetails =
        error instanceof Error
            ? `${error.name}: ${error.message}${error.stack ? `\n\n${error.stack}` : ""}`
            : typeof error === "string"
              ? error
              : error != null
                ? JSON.stringify(error, null, 2)
                : null;

    const handleCopy = () => {
        if (!rawDetails || typeof navigator === "undefined" || !navigator.clipboard) return;
        void navigator.clipboard.writeText(rawDetails).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2_000);
        });
    };

    const card = (
        <div className="relative w-full max-w-lg overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-7 shadow-[var(--shadow-md)] backdrop-blur-xl sm:p-8">
            <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-20 right-0 h-44 w-44 rounded-full opacity-[0.14] blur-[65px]"
                style={{
                    background: isNotFound
                        ? "var(--accent)"
                        : isOffline
                          ? "var(--status-warn)"
                          : "var(--status-err)",
                }}
            />

            <div className="relative">
                <div className="flex items-center justify-between gap-3">
                    <div
                        className={`flex h-12 w-12 items-center justify-center rounded-2xl ring-1 ${
                            isNotFound
                                ? "bg-[var(--accent-soft)] text-[var(--accent)] ring-[var(--accent)]/25"
                                : isOffline
                                  ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)] ring-[var(--status-warn)]/25"
                                  : "bg-[var(--status-err-bg)] text-[var(--status-err)] ring-[var(--status-err)]/25"
                        }`}
                    >
                        {isOffline ? (
                            <WifiOff className="h-6 w-6" />
                        ) : isNotFound ? (
                            <Compass className="h-6 w-6" />
                        ) : (
                            <AlertTriangle className="h-6 w-6" />
                        )}
                    </div>
                    <span
                        className={`rounded-full px-3 py-1 font-mono text-[10.5px] font-semibold tracking-wider ${
                            isNotFound
                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                : isOffline
                                  ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                  : "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                        }`}
                    >
                        {badgeText}
                    </span>
                </div>

                <h2 className="mt-5 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
                    {heading}
                </h2>
                <p className="mt-1.5 text-[14px] leading-relaxed text-[var(--text-secondary)]">{subtitle}</p>

                <div className="mt-6 flex flex-wrap items-center gap-2.5">
                    {onRetry && (
                        <button
                            type="button"
                            onClick={onRetry}
                            className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[14.5px] font-semibold text-[var(--accent-fg)] shadow-sm transition-all active:scale-[0.98] hover:bg-[var(--accent-hover)]"
                        >
                            <RefreshCw className="h-4 w-4" />
                            <span>{retryLabel ?? "Try Again"}</span>
                        </button>
                    )}
                    {onGoHome && (
                        <button
                            type="button"
                            onClick={onGoHome}
                            className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                            <Home className="h-4 w-4" />
                            <span>Back to Workspace</span>
                        </button>
                    )}
                    {!onRetry && !onGoHome && (
                        <button
                            type="button"
                            onClick={() => window.location.reload()}
                            className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[14.5px] font-semibold text-[var(--accent-fg)]"
                        >
                            <RefreshCw className="h-4 w-4" />
                            <span>Reload Sentinel</span>
                        </button>
                    )}
                </div>

                {rawDetails && (
                    <div className="mt-5 border-t border-[var(--border-subtle)] pt-4">
                        <div className="flex items-center justify-between gap-2">
                            <button
                                type="button"
                                onClick={() => setDetailsOpen((o) => !o)}
                                className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                {detailsOpen ? (
                                    <ChevronDown className="h-4 w-4" />
                                ) : (
                                    <ChevronRight className="h-4 w-4" />
                                )}
                                <span>Technical diagnostics</span>
                            </button>
                            {detailsOpen && (
                                <button
                                    type="button"
                                    onClick={handleCopy}
                                    className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                >
                                    {copied ? (
                                        <>
                                            <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                            <span>Copied</span>
                                        </>
                                    ) : (
                                        <>
                                            <Copy className="h-3.5 w-3.5" />
                                            <span>Copy</span>
                                        </>
                                    )}
                                </button>
                            )}
                        </div>
                        {detailsOpen && (
                            <pre className="mt-2.5 max-h-48 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                {rawDetails}
                            </pre>
                        )}
                    </div>
                )}
            </div>
        </div>
    );

    if (fullScreen) {
        return (
            <div className="safe-pt safe-pb flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] px-5 py-10">
                {card}
            </div>
        );
    }

    return <div className="flex min-h-[55dvh] items-center justify-center px-3 py-8">{card}</div>;
}

export function NotFoundScreen() {
    return (
        <ErrorSurface
            kind="not_found"
            onGoHome={() => {
                window.location.assign("/");
            }}
        />
    );
}
