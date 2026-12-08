const CHUNK_RELOAD_KEY = "sentinel.chunk-reload.v2";
const CHUNK_RELOAD_COOLDOWN_MS = 20_000;

const STALE_CHUNK_PATTERNS: ReadonlyArray<RegExp> = [
    /failed to fetch dynamically imported module/i,
    /importing a module script failed/i,
    /error loading dynamically imported module/i,
    /failed to load module script/i,
    /unable to preload css/i,
    /loading (?:css )?chunk [\w-]+ failed/i,
    /chunkloaderror/i,
];

let recoveryInFlight = false;

/**
 * Returns true when an error comes from a stale JS/CSS dynamic import after a
 * new Sentinel build was deployed while the tab held an older `index.html`.
 */
export function isStaleChunkError(err: unknown): boolean {
    if (!err) return false;
    const parts: string[] = [];
    if (err instanceof Error) {
        if (err.name) parts.push(err.name);
        if (err.message) parts.push(err.message);
    } else if (typeof err === "string") {
        parts.push(err);
    } else if (typeof err === "object" && "message" in err && typeof err.message === "string") {
        parts.push(err.message);
    }
    const haystack = parts.join(" ");
    if (!haystack) return false;
    return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(haystack));
}

/**
 * Clears cached HTML shell entries (`/` and `/index.html`) directly via CacheStorage
 * and promotes any waiting Service Worker so even an older already-installed SW is
 * forced to fetch the fresh `index.html` from the server on reload (no hard refresh needed).
 */
export async function purgeStaleShellCaches(): Promise<void> {
    if (typeof window === "undefined") return;

    const tasks: Array<Promise<unknown>> = [];

    if ("caches" in window) {
        tasks.push(
            window.caches
                .keys()
                .then((keys) =>
                    Promise.all(
                        keys
                            .filter((k) => k.startsWith("sentinel-shell-"))
                            .map((k) =>
                                window.caches.open(k).then(async (cache) => {
                                    await Promise.allSettled([
                                        cache.delete("/"),
                                        cache.delete("/index.html"),
                                    ]);
                                }),
                            ),
                    ),
                )
                .catch(() => undefined),
        );
    }

    if ("serviceWorker" in navigator) {
        tasks.push(
            navigator.serviceWorker
                .getRegistration()
                .then((reg) => {
                    if (!reg) return;
                    try {
                        reg.active?.postMessage({ type: "PURGE_SHELL_CACHE" });
                    } catch {
                        // ignore postMessage errors
                    }
                    if (reg.waiting) {
                        try {
                            reg.waiting.postMessage({ type: "SKIP_WAITING" });
                        } catch {
                            // ignore postMessage errors
                        }
                    }
                    void reg.update().catch(() => undefined);
                })
                .catch(() => undefined),
        );
    }

    await Promise.allSettled(tasks);
}

/**
 * Automatically purges stale Service Worker shell caches and performs a single
 * clean reload so newly deployed updates never leave the user stuck on an error card.
 *
 * Returns `true` if a reload has been scheduled (caller should suppress error UI).
 */
export function recoverFromStaleChunk(force = false): boolean {
    if (typeof window === "undefined") return false;
    if (recoveryInFlight) return true;

    if (!force) {
        try {
            const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? "0");
            if (Number.isFinite(last) && Date.now() - last < CHUNK_RELOAD_COOLDOWN_MS) {
                return false;
            }
            window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
        } catch {
            // ignore storage errors
        }
    }

    recoveryInFlight = true;
    const timeout = new Promise<void>((resolve) => {
        window.setTimeout(resolve, 450);
    });
    void Promise.race([purgeStaleShellCaches(), timeout]).finally(() => {
        window.location.reload();
    });
    return true;
}
