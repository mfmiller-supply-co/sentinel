import { useEffect, useState } from "react";

export type CameraLens = "main" | "package";

export function cameraSnapshotUrl(cameraId: string, lens: CameraLens = "main"): string {
    const base = `/api/v1/resources/${encodeURIComponent(cameraId)}/snapshot`;
    return lens === "package" ? `${base}?lens=package` : base;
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
    const [latest, setLatest] = useState<{ base: string; src: string } | null>(null);
    const [loadedBase, setLoadedBase] = useState<string | null>(null);

    const activeSrc = latest && latest.base === baseUrl ? latest.src : baseUrl;
    const loaded = loadedBase === baseUrl;

    useEffect(() => {
        if (paused) return;
        let cancelled = false;
        const sep = baseUrl.includes("?") ? "&" : "?";
        const loadNext = () => {
            if (document.visibilityState === "hidden") return;
            const nextUrl = `${baseUrl}${sep}t=${Date.now()}`;
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
                if (!cancelled) {
                    setLatest({ base: baseUrl, src: nextUrl });
                    setLoadedBase(baseUrl);
                }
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
                onLoad={() => setLoadedBase(baseUrl)}
                className={`pointer-events-none h-full w-full select-none object-cover transition-opacity duration-150 ${
                    loaded ? "opacity-100" : "opacity-0"
                } ${className}`}
            />
        </div>
    );
}
