const CACHE_NAME = "sentinel-shell-v43";
const RUNTIME_ASSET_CACHE = "sentinel-assets-v35";
const OFFLINE_MANUALS_CACHE = "sentinel-offline-manuals-v1";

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

function isSensitiveRequest(url) {
    if (isPinnedManualFile(url)) {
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
                                k !== OFFLINE_MANUALS_CACHE,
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
        void self.skipWaiting();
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
        const notifOptions = {
            body: payload.body,
            icon: "/icon-192.png",
            badge: "/favicon-32.png",
            tag: payload.tag || "sentinel-push",
            renotify: true,
            data: {
                url: payload.url || "/security",
                event_type: payload.event_type || null,
            },
        };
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
    const targetUrl =
        (event.notification && event.notification.data && event.notification.data.url) || "/security";

    event.waitUntil(
        self.clients
            .matchAll({ type: "window", includeUncontrolled: true })
            .then((clientList) => {
                for (const client of clientList) {
                    if (client.url.startsWith(self.location.origin) && "focus" in client) {
                        if ("navigate" in client && typeof client.navigate === "function") {
                            return client.navigate(targetUrl).then(() => client.focus());
                        }
                        return client.focus();
                    }
                }
                if (self.clients.openWindow) {
                    return self.clients.openWindow(targetUrl);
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
    if (url.origin !== self.location.origin || isSensitiveRequest(url)) {
        return;
    }

    // 0. Pinned offline house manuals PDFs: serve offline cache if pinned, else network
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

    // 1. HTML document navigations: Cache-first from the active SW's versioned shell cache
    // so mobile/PWA launches ALWAYS render the cached version instantaneously at 0ms.
    if (req.mode === "navigate") {
        event.respondWith(
            caches.open(CACHE_NAME).then(async (cache) => {
                const cachedShell = await cache.match("/");
                if (cachedShell) {
                    return cachedShell;
                }
                try {
                    const resp = await fetch(req);
                    if (resp.ok && (resp.headers.get("content-type") || "").includes("text/html")) {
                        void cache.put("/", resp.clone());
                    }
                    return resp;
                } catch {
                    const offlinePage = await caches.match("/offline.html");
                    return (
                        offlinePage ||
                        new Response("Sentinel is offline.", {
                            status: 503,
                            headers: { "Content-Type": "text/plain; charset=utf-8" },
                        })
                    );
                }
            }),
        );
        return;
    }

    // 2. Content-hashed build assets (/assets/*) and immutable uploaded media: Cache-first
    if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/api/v1/assets/")) {
        event.respondWith(
            caches.open(RUNTIME_ASSET_CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                if (cached) return cached;
                const resp = await fetch(req);
                const ct = (resp.headers.get("content-type") || "").toLowerCase();
                if (resp.ok && !ct.includes("text/html")) {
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
