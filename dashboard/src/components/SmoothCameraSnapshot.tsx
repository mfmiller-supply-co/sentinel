import { useEffect, useState } from "react";

export type CameraLens = "main" | "package";

export function cameraSnapshotUrl(cameraId: string, lens: CameraLens = "main", cacheBust?: number): string {
    const base = `/api/v1/resources/${encodeURIComponent(cameraId)}/snapshot`;
    const params = new URLSearchParams();
    if (lens === "package") params.set("lens", "package");
    if (cacheBust !== undefined) params.set("t", String(cacheBust));
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
}

/**
 * Double-buffered camera tile image: loads the next snapshot off-screen and swaps
 * atomically on decode so camera tiles refresh smoothly with zero flicker.
 */
export function SmoothCameraSnapshot({
    cameraId,
    lens = "main",
    alt,
    refreshIntervalMs = 3_500,
    paused = false,
    manualTick = 0,
    aspectClassName = "aspect-video",
    className = "",
}: {
    cameraId: string;
    lens?: CameraLens;
    alt: string;
    refreshIntervalMs?: number;
    paused?: boolean;
    manualTick?: number;
    aspectClassName?: string;
    className?: string;
}) {
    const baseUrl = cameraSnapshotUrl(cameraId, lens);
    const [mountTs, setMountTs] = useState(() => Date.now());
    const [latest, setLatest] = useState<{ base: string; src: string } | null>(null);
    const [loadedBase, setLoadedBase] = useState<string | null>(null);
    const [errorRetries, setErrorRetries] = useState(0);

    const initialSrc = cameraSnapshotUrl(cameraId, lens, mountTs);
    const activeSrc = !paused && latest && latest.base === baseUrl ? latest.src : initialSrc;
    const loaded = loadedBase === baseUrl;

    // Auto-retry initial poster load on transient 502/network hiccups even when paused
    useEffect(() => {
        if (loaded || errorRetries === 0) return;
        const delayMs = Math.min(8_000, 1_200 * errorRetries);
        const timer = window.setTimeout(() => {
            setMountTs(Date.now());
        }, delayMs);
        return () => window.clearTimeout(timer);
    }, [loaded, errorRetries]);

    useEffect(() => {
        if (paused) return;
        const onVisible = () => {
            if (document.visibilityState === "visible") {
                setMountTs(Date.now());
            }
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => document.removeEventListener("visibilitychange", onVisible);
    }, [paused]);

    useEffect(() => {
        if (paused) return;
        let cancelled = false;
        let inFlight = false;
        const sep = baseUrl.includes("?") ? "&" : "?";
        const loadNext = () => {
            if (document.visibilityState === "hidden" || inFlight) return;
            inFlight = true;
            const nextUrl = `${baseUrl}${sep}t=${Date.now()}`;
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
                inFlight = false;
                if (!cancelled) {
                    setLatest({ base: baseUrl, src: nextUrl });
                    setLoadedBase(baseUrl);
                }
            };
            img.onerror = () => {
                inFlight = false;
            };
            img.src = nextUrl;
        };

        if (manualTick > 0) {
            loadNext();
        }
        const id = window.setInterval(loadNext, refreshIntervalMs);
        return () => {
            cancelled = true;
            window.clearInterval(id);
        };
    }, [baseUrl, manualTick, paused, refreshIntervalMs]);

    return (
        <div className={`relative w-full overflow-hidden bg-[var(--bg-terminal)] ${aspectClassName}`}>
            {!loaded && <div className="sentinel-shimmer absolute inset-0 opacity-70" />}
            <img
                src={activeSrc}
                alt={alt}
                draggable={false}
                decoding="async"
                onLoad={() => {
                    setLoadedBase(baseUrl);
                    setErrorRetries(0);
                }}
                onError={() => {
                    if (!loaded) {
                        setErrorRetries((n) => n + 1);
                    }
                }}
                className={`pointer-events-none h-full w-full select-none object-cover transition-opacity duration-150 ${
                    loaded ? "opacity-100" : "opacity-0"
                } ${className}`}
            />
        </div>
    );
}
