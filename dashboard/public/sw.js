const SW_BUILD_ID = "dev";
const CACHE_NAME = "sentinel-shell-dev";
const RUNTIME_ASSET_CACHE = "sentinel-assets-dev";
const OFFLINE_MANUALS_CACHE = "sentinel-offline-manuals-v1";
const MAP_TILE_CACHE = "sentinel-map-tiles-v1";
const RADAR_TILE_CACHE = "sentinel-radar-tiles-v1";
const TWIN_ASSET_CACHE = "sentinel-twin-assets-v1";
let lastPrunedTwinReleaseId = null;
const NAV_NETWORK_TIMEOUT_MS = 1800;
const RADAR_TILE_FRESH_MS = 150_000;
const MAP_TILE_MAX_ENTRIES = 450;
const RADAR_TILE_MAX_ENTRIES = 320;

const SHELL_ASSETS = [
    "/offline.html",
    "/offline.js",
    "/manifest.webmanifest",
    "/icon.svg",
    "/icon-192.png",
    "/icon-512.png",
    "/apple-touch-icon.png",
    "/favicon-32.png",
    "/theme-init.js",
];

// Paths that MUST NEVER be cached by the PWA Service Worker
const NEVER_CACHE_PREFIXES = [
    "/api/v1/auth",
    "/api/v1/tokens",
    "/api/v1/commands",
    "/api/v1/audit",
    "/api/v1/system",
    "/api/v1/ws",
    "/api/v1/events",
    "/api/v1/pwa",
    "/mcp",
    "/cdn-cgi/",
];

let unreadBadgeCount = 0;

function isPinnedManualFile(url) {
    if (url.pathname.startsWith("/api/v1/house/documents/") && url.pathname.endsWith("/file")) {
        return true;
    }
    return (
        url.pathname.startsWith("/api/v1/house/attachments/") &&
        (url.pathname.endsWith("/content") || url.pathname.endsWith("/download"))
    );
}

function isOpenFreeMapAsset(url) {
    return url.origin === "https://tiles.openfreemap.org";
}

function isWeatherRadarTile(url) {
    return url.origin === self.location.origin && url.pathname.startsWith("/api/v1/weather/radar/tile/");
}

function isStaticBasemapTile(url) {
    return (
        isWeatherRadarTile(url) &&
        url.pathname.startsWith("/api/v1/weather/radar/tile/basemap-")
    );
}

function isTwinImmutableAsset(url) {
    return (
        url.origin === self.location.origin &&
        (url.pathname.startsWith("/api/v1/twin/assets/") || url.pathname === "/api/v1/twin/pack") &&
        url.searchParams.has("r")
    );
}

async function pruneStaleTwinReleases(cache, activeReleaseId) {
    if (!activeReleaseId || lastPrunedTwinReleaseId === activeReleaseId) return;
    lastPrunedTwinReleaseId = activeReleaseId;
    try {
        const keys = await cache.keys();
        const stale = keys.filter((req) => {
            try {
                const u = new URL(req.url);
                return u.searchParams.get("r") !== activeReleaseId;
            } catch {
                return false;
            }
        });
        if (stale.length > 0) {
            await Promise.all(stale.map((k) => cache.delete(k)));
        }
    } catch {
        // ignore cache eviction errors
    }
}

async function pruneCache(cacheName, maxEntries) {
    try {
        const cache = await caches.open(cacheName);
        const keys = await cache.keys();
        if (keys.length > maxEntries + 40) {
            const excess = keys.length - maxEntries;
            await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
        }
    } catch {
        // ignore cache eviction errors
    }
}

async function putStampedResponse(cache, req, resp) {
    try {
        const buf = await resp.clone().arrayBuffer();
        const headers = new Headers(resp.headers);
        headers.set("X-Sentinel-Cached-At", String(Date.now()));
        await cache.put(
            req,
            new Response(buf, {
                status: resp.status,
                statusText: resp.statusText,
                headers,
            }),
        );
    } catch {
        // ignore quota or opaque response errors
    }
}

function isSensitiveRequest(url) {
    if (isPinnedManualFile(url) || isWeatherRadarTile(url) || isTwinImmutableAsset(url)) {
        return false;
    }
    if (NEVER_CACHE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
        return true;
    }
    if (
        url.pathname.includes("/snapshot") ||
        url.pathname.includes("/stream") ||
        url.pathname.includes("/live-ws") ||
        url.pathname.includes("/clip")
    ) {
        return true;
    }
    if (url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/v1/assets/")) {
        return true;
    }
    return false;
}

/**
 * Pre-caches the shell AND parses the fresh index.html to silently download the new
 * content-hashed JS/CSS bundles in the background before activation.
 * Does NOT call skipWaiting() automatically so active sessions are never abruptly reloaded.
 */
async function precacheShellAndEntryAssets() {
    const shellCache = await caches.open(CACHE_NAME);
    const assetCache = await caches.open(RUNTIME_ASSET_CACHE);

    await Promise.allSettled(
        SHELL_ASSETS.map((asset) => shellCache.add(new Request(asset, { cache: "reload" }))),
    );

    try {
        const indexResp = await fetch(new Request("/", { cache: "reload" }));
        if (indexResp.ok && (indexResp.headers.get("content-type") || "").includes("text/html")) {
            await shellCache.put("/", indexResp.clone());
            const html = await indexResp.text();
            const assetUrls = new Set();
            const regex = /(?:src|href)=["'](\/assets\/[^"']+\.(?:js|css))["']/g;
            let match = regex.exec(html);
            while (match) {
                assetUrls.add(match[1]);
                match = regex.exec(html);
            }
            await Promise.allSettled(
                Array.from(assetUrls).map((url) => assetCache.add(new Request(url, { cache: "reload" }))),
            );
        }
    } catch {
        // Offline or transient failure — keep going cleanly
    }
}

self.addEventListener("install", (event) => {
    event.waitUntil(precacheShellAndEntryAssets());
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter(
                            (k) =>
                                k !== CACHE_NAME &&
                                k !== RUNTIME_ASSET_CACHE &&
                                k !== OFFLINE_MANUALS_CACHE &&
                                k !== MAP_TILE_CACHE &&
                                k !== RADAR_TILE_CACHE &&
                                k !== TWIN_ASSET_CACHE,
                        )
                        .map((k) => caches.delete(k)),
                ),
            )
            .then(() => self.clients.claim()),
    );
});

self.addEventListener("message", (event) => {
    if (!event.data) return;
    if (event.data.type === "SKIP_WAITING") {
        // Wrap in waitUntil so iOS/iPadOS WebKit never suspends the waiting SW before skipWaiting finishes
        event.waitUntil(self.skipWaiting());
    } else if (event.data.type === "PURGE_SHELL_CACHE") {
        event.waitUntil(
            caches
                .open(CACHE_NAME)
                .then((cache) => Promise.allSettled([cache.delete("/"), cache.delete("/index.html")]))
                .catch(() => undefined),
        );
    } else if (event.data.type === "CLEAR_BADGE") {
        unreadBadgeCount = 0;
        if (self.navigator && typeof self.navigator.clearAppBadge === "function") {
            void self.navigator.clearAppBadge().catch(() => undefined);
        }
    }
});

// True Background Web Push handler (works on iPhone Home Screen PWAs even when closed!)
self.addEventListener("push", (event) => {
    let payload = {
        title: "Sentinel Alert",
        body: "Open Sentinel to view household activity.",
        url: "/security",
        tag: "sentinel-push",
        badge_increment: 1,
    };
    if (event.data) {
        try {
            const parsed = event.data.json();
            payload = { ...payload, ...parsed };
        } catch {
            try {
                const txt = event.data.text();
                if (txt) payload.body = txt;
            } catch {
                // ignore malformed push data
            }
        }
    }

    const work = async () => {
        if (payload.badge_increment && payload.badge_increment > 0) {
            unreadBadgeCount += payload.badge_increment;
            if (self.navigator && typeof self.navigator.setAppBadge === "function") {
                await self.navigator.setAppBadge(unreadBadgeCount).catch(() => undefined);
            }
        }
        const actionUrls = {};
        const notifActions = [];
        if (Array.isArray(payload.actions)) {
            for (const act of payload.actions.slice(0, 3)) {
                if (act && typeof act.action === "string" && typeof act.title === "string") {
                    notifActions.push({ action: act.action, title: act.title });
                    if (typeof act.url === "string" && act.url.length > 0) {
                        actionUrls[act.action] = act.url;
                    }
                }
            }
        }
        const notifOptions = {
            body: payload.body,
            icon: "/icon-192.png",
            badge: "/favicon-32.png",
            tag: payload.tag || "sentinel-push",
            renotify: true,
            data: {
                url: payload.url || "/security",
                event_type: payload.event_type || null,
                resource_id: payload.resource_id || null,
                action_urls: actionUrls,
            },
        };
        if (notifActions.length > 0) {
            notifOptions.actions = notifActions;
        }
        if (typeof payload.image === "string" && payload.image.length > 0) {
            try {
                notifOptions.image = new URL(payload.image, self.location.origin).href;
            } catch {
                // ignore malformed snapshot URL
            }
        }
        await self.registration.showNotification(payload.title, notifOptions);
    };

    event.waitUntil(work());
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    unreadBadgeCount = 0;
    if (self.navigator && typeof self.navigator.clearAppBadge === "function") {
        void self.navigator.clearAppBadge().catch(() => undefined);
    }
    const notifData = (event.notification && event.notification.data) || {};
    const clickedAction = typeof event.action === "string" && event.action.length > 0 ? event.action : null;
    const rawTarget =
        (clickedAction && notifData.action_urls && notifData.action_urls[clickedAction]) ||
        notifData.url ||
        "/security";
    let resolvedUrl;
    try {
        resolvedUrl = new URL(rawTarget, self.location.origin);
        if (resolvedUrl.origin !== self.location.origin) {
            resolvedUrl = new URL("/security", self.location.origin);
        }
    } catch {
        resolvedUrl = new URL("/security", self.location.origin);
    }
    const absoluteTarget = resolvedUrl.href;
    const relativeTarget = `${resolvedUrl.pathname}${resolvedUrl.search}${resolvedUrl.hash}`;

    const navigateViaMessage = (client) =>
        new Promise((resolve) => {
            try {
                const channel = new MessageChannel();
                const timer = setTimeout(() => resolve(false), 1200);
                channel.port1.onmessage = () => {
                    clearTimeout(timer);
                    resolve(true);
                };
                client.postMessage({ type: "SENTINEL_NAVIGATE", url: relativeTarget }, [channel.port2]);
            } catch {
                resolve(false);
            }
        });

    event.waitUntil(
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clientList) => {
            const sameOrigin = clientList.filter(
                (c) => typeof c.url === "string" && c.url.startsWith(self.location.origin),
            );
            const targetClient =
                sameOrigin.find((c) => c.focused || c.visibilityState === "visible") || sameOrigin[0];

            if (targetClient) {
                if ("focus" in targetClient && typeof targetClient.focus === "function") {
                    await targetClient.focus().catch(() => undefined);
                }
                const handledBySpa = await navigateViaMessage(targetClient);
                if (handledBySpa) {
                    return targetClient;
                }
                if ("navigate" in targetClient && typeof targetClient.navigate === "function") {
                    try {
                        const navigated = await targetClient.navigate(absoluteTarget);
                        if (navigated && "focus" in navigated) {
                            await navigated.focus().catch(() => undefined);
                        }
                        return navigated;
                    } catch {
                        // Fall through to openWindow if iOS/Safari rejects client.navigate
                    }
                }
            }
            if (self.clients.openWindow) {
                return self.clients.openWindow(absoluteTarget);
            }
            return undefined;
        }),
    );
});

self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.method !== "GET") {
        return;
    }
    const url = new URL(req.url);

    // 0a. OpenFreeMap 3x Retina vector styles, fonts, sprites & vector PBF tiles:
    // Cache-first for instant 0ms map rendering on repeat visits to /weather and /radar.
    if (isOpenFreeMapAsset(url)) {
        event.respondWith(
            caches.open(MAP_TILE_CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                const isStyleJson = url.pathname.startsWith("/styles/");
                if (cached) {
                    if (isStyleJson) {
                        void fetch(req)
                            .then((fresh) => {
                                if (fresh.ok) {
                                    void cache.put(req, fresh.clone());
                                }
                            })
                            .catch(() => undefined);
                    }
                    return cached;
                }
                const resp = await fetch(req);
                if (resp.ok) {
                    void cache.put(req, resp.clone()).then(() => pruneCache(MAP_TILE_CACHE, MAP_TILE_MAX_ENTRIES));
                }
                return resp;
            }),
        );
        return;
    }

    if (url.origin !== self.location.origin || isSensitiveRequest(url)) {
        return;
    }

    // 0b. Sentinel radar & satellite tiles:
    // - Static basemaps (satellite/topo/dark/light): cache-first for instant map loads
    // - Live radar / HRRR / GOES / MRMS tiles: instant hit for 150s, fresh network after TTL
    if (isWeatherRadarTile(url)) {
        if (isStaticBasemapTile(url)) {
            event.respondWith(
                caches.open(MAP_TILE_CACHE).then(async (cache) => {
                    const cached = await cache.match(req);
                    if (cached) return cached;
                    const resp = await fetch(req);
                    if (resp.ok) {
                        void cache
                            .put(req, resp.clone())
                            .then(() => pruneCache(MAP_TILE_CACHE, MAP_TILE_MAX_ENTRIES));
                    }
                    return resp;
                }),
            );
            return;
        }
        event.respondWith(
            caches.open(RADAR_TILE_CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                if (cached) {
                    const cachedAt = Number(cached.headers.get("X-Sentinel-Cached-At") || "0");
                    if (Number.isFinite(cachedAt) && Date.now() - cachedAt < RADAR_TILE_FRESH_MS) {
                        return cached;
                    }
                }
                try {
                    const resp = await fetch(req);
                    if (resp.ok) {
                        void putStampedResponse(cache, req, resp).then(() =>
                            pruneCache(RADAR_TILE_CACHE, RADAR_TILE_MAX_ENTRIES),
                        );
                    }
                    return resp;
                } catch {
                    if (cached) return cached;
                    throw new Error("Radar tile network error");
                }
            }),
        );
        return;
    }

    // 0d. Immutable versioned 3D Digital Twin .glb assets (?r=<release_id>):
    // Cache-first for instant 0ms repeat loads; auto-prunes older releases when a new bundle is pushed.
    if (isTwinImmutableAsset(url)) {
        const releaseId = url.searchParams.get("r");
        event.respondWith(
            caches.open(TWIN_ASSET_CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                if (cached) return cached;
                const resp = await fetch(req);
                if (resp.ok) {
                    void cache.put(req, resp.clone()).then(() => {
                        if (releaseId) void pruneStaleTwinReleases(cache, releaseId);
                    });
                }
                return resp;
            }),
        );
        return;
    }

    // 0c. Pinned offline house manuals PDFs: serve offline cache if pinned, else network
    if (isPinnedManualFile(url)) {
        event.respondWith(
            caches.open(OFFLINE_MANUALS_CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                if (cached) return cached;
                return fetch(req);
            }),
        );
        return;
    }

    // 1. HTML document navigations:
    // Network-first with a short offline race timeout (1.8s) so opening the iOS/macOS PWA
    // after a deploy ALWAYS loads the fresh index.html immediately (zero hard refresh needed!),
    // while offline or sluggish cellular connections still fall back smoothly to the cached shell.
    // Bypass cache when completing Zero Trust edge authentication (e.g. Cloudflare Access).
    if (req.mode === "navigate") {
        if (url.searchParams.has("cf_auth") || url.pathname.startsWith("/cdn-cgi/")) {
            return;
        }
        const wantsFreshShell =
            req.cache === "reload" ||
            req.cache === "no-cache" ||
            url.searchParams.has("_refresh") ||
            url.searchParams.has("_v");
        event.respondWith(
            caches.open(CACHE_NAME).then(async (cache) => {
                const cachedShell = await cache.match("/");
                const fetchFreshShell = async () => {
                    const resp = await fetch(new Request("/", { cache: "no-store" }));
                    if (resp.ok && (resp.headers.get("content-type") || "").includes("text/html")) {
                        await cache.put("/", resp.clone());
                    }
                    return resp;
                };

                const fallbackResponse = async () => {
                    if (cachedShell) return cachedShell;
                    const offlinePage = await caches.match("/offline.html");
                    return (
                        offlinePage ||
                        new Response(`Sentinel is offline (${SW_BUILD_ID}).`, {
                            status: 503,
                            headers: { "Content-Type": "text/plain; charset=utf-8" },
                        })
                    );
                };

                if (wantsFreshShell || !cachedShell) {
                    try {
                        return await fetchFreshShell();
                    } catch {
                        return fallbackResponse();
                    }
                }

                // Network-first with fast timeout race against cached shell
                let timerId = null;
                try {
                    const networkPromise = fetchFreshShell();
                    // Keep the cache warm even if the timeout wins the race
                    void networkPromise.catch(() => undefined);
                    const timeoutPromise = new Promise((resolve) => {
                        timerId = setTimeout(() => resolve(null), NAV_NETWORK_TIMEOUT_MS);
                    });
                    const winner = await Promise.race([networkPromise, timeoutPromise]);
                    if (timerId !== null) clearTimeout(timerId);
                    if (winner && winner.ok) {
                        return winner;
                    }
                    return cachedShell;
                } catch {
                    if (timerId !== null) clearTimeout(timerId);
                    return fallbackResponse();
                }
            }),
        );
        return;
    }

    // 2. Content-hashed build assets (/assets/*) and immutable uploaded media: Cache-first.
    // If a hashed /assets/* file returns 404, a new build just landed: purge cached `/`
    // immediately and trigger an SW update check so reload pulls the new index.html cleanly.
    if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/api/v1/assets/")) {
        event.respondWith(
            caches.open(RUNTIME_ASSET_CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                if (cached) return cached;
                const resp = await fetch(req);
                const ct = (resp.headers.get("content-type") || "").toLowerCase();
                if (resp.status === 404 && url.pathname.startsWith("/assets/")) {
                    void caches
                        .open(CACHE_NAME)
                        .then((shellCache) =>
                            Promise.allSettled([shellCache.delete("/"), shellCache.delete("/index.html")]),
                        )
                        .catch(() => undefined);
                    void self.registration?.update?.().catch(() => undefined);
                } else if (resp.ok && !ct.includes("text/html")) {
                    void cache.put(req, resp.clone());
                }
                return resp;
            }),
        );
        return;
    }

    // 3. Static shell icons, splash images, manifest, theme-init: Stale-while-revalidate
    event.respondWith(
        caches.open(CACHE_NAME).then(async (cache) => {
            const cached = await cache.match(req);
            const networkPromise = fetch(req)
                .then((resp) => {
                    const ct = (resp.headers.get("content-type") || "").toLowerCase();
                    if (resp.ok && !ct.includes("text/html")) {
                        void cache.put(req, resp.clone());
                    }
                    return resp;
                })
                .catch(() => cached);

            return cached || networkPromise;
        }),
    );
});
