import { useSyncExternalStore } from "react";
import { api, type PushDispatchReport } from "../api/client";
import { toast } from "../store/toastStore";
import {
    arrayBufferToBase64Url,
    base64UrlToUint8Array,
    clearAppBadge,
    detectFriendlyDeviceLabel,
} from "./nativeCapabilities";

export const CLIENT_BUILD_SHA: string =
    typeof SENTINEL_BUILD_SHA === "string" && SENTINEL_BUILD_SHA.trim().length > 0
        ? SENTINEL_BUILD_SHA.trim()
        : "dev";
export const CLIENT_SHORT_SHA: string = CLIENT_BUILD_SHA === "dev" ? "dev" : CLIENT_BUILD_SHA.slice(0, 7);

export interface BeforeInstallPromptEvent extends Event {
    readonly platforms: string[];
    readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
    prompt(): Promise<void>;
}

export type SwStatus = "unsupported" | "idle" | "registering" | "active" | "update-ready" | "error";

export interface PwaSnapshot {
    isStandalone: boolean;
    isIos: boolean;
    isSecureContext: boolean;
    isOnline: boolean;
    canNativeInstall: boolean;
    swStatus: SwStatus;
    updateReady: boolean;
    availableBuildSha: string | null;
    updateBannerDismissed: boolean;
    isUpdating: boolean;
    isApplyingUpdate: boolean;
    notificationPermission: NotificationPermission | "unsupported";
    doorbellAlertsEnabled: boolean;
    detectionAlertsEnabled: boolean;
    pushSupported: boolean;
    pushSubscribed: boolean;
    installBannerDismissed: boolean;
}

const DISMISS_KEY = "sentinel.pwa.install-dismissed.v1";
const DOORBELL_ALERTS_KEY = "sentinel.pwa.doorbell-alerts.v1";
const DETECTION_ALERTS_KEY = "sentinel.pwa.detection-alerts.v1";
const SWAP_GUARD_KEY = "sentinel.pwa.last-swap-ts.v1";
const SWAP_TARGET_SHA_KEY = "sentinel.pwa.last-swap-sha.v1";
const LAST_SEEN_BUILD_KEY = "sentinel.pwa.last-seen-build.v1";
const RESUME_AUTO_APPLY_WINDOW_MS = 8_000;
const POST_SWAP_COOLDOWN_MS = 20_000;
const HEALTH_POLL_INTERVAL_MS = 2 * 60_000;

function detectStandalone(): boolean {
    if (typeof window === "undefined") return false;
    const nav = window.navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true) return true;
    if (typeof window.matchMedia === "function") {
        if (window.matchMedia("(display-mode: standalone)").matches) return true;
        if (window.matchMedia("(display-mode: window-controls-overlay)").matches) return true;
    }
    return false;
}

function detectIos(): boolean {
    if (typeof window === "undefined") return false;
    const ua = window.navigator.userAgent || "";
    if (/iPad|iPhone|iPod/i.test(ua)) return true;
    return window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1;
}

function readNotificationPermission(): NotificationPermission | "unsupported" {
    if (typeof window === "undefined" || typeof Notification === "undefined") {
        return "unsupported";
    }
    return Notification.permission;
}

function readBoolStorage(key: string): boolean {
    if (typeof window === "undefined") return false;
    try {
        return window.localStorage.getItem(key) === "true";
    } catch {
        return false;
    }
}

function isLaunchSplashVisible(): boolean {
    if (typeof document === "undefined") return false;
    const el = document.getElementById("sentinel-splash");
    return Boolean(el && el.dataset.state !== "hidden");
}

function setLaunchSplashStatus(message: string): void {
    if (typeof document === "undefined") return;
    const el = document.getElementById("sentinel-splash-status");
    if (el) {
        el.textContent = message;
    }
}

function recentlySwapped(): boolean {
    if (typeof window === "undefined") return false;
    try {
        const last = Number(window.sessionStorage.getItem(SWAP_GUARD_KEY) ?? "0");
        return Date.now() - last < POST_SWAP_COOLDOWN_MS;
    } catch {
        return false;
    }
}

function markSwappedNow(targetSha?: string | null): void {
    if (typeof window === "undefined") return;
    try {
        window.sessionStorage.setItem(SWAP_GUARD_KEY, String(Date.now()));
        if (targetSha) {
            window.sessionStorage.setItem(SWAP_TARGET_SHA_KEY, targetSha);
        }
    } catch {
        // ignore storage errors
    }
}

function alreadyAttemptedSwapForSha(targetSha: string): boolean {
    if (typeof window === "undefined") return false;
    try {
        const lastSha = window.sessionStorage.getItem(SWAP_TARGET_SHA_KEY);
        return lastSha === targetSha && recentlySwapped();
    } catch {
        return false;
    }
}

async function purgeCachedHtmlShell(): Promise<void> {
    if (typeof window === "undefined" || !("caches" in window)) return;
    try {
        const keys = await window.caches.keys();
        const shellCaches = keys.filter((k) => k.startsWith("sentinel-shell-"));
        await Promise.allSettled(
            shellCaches.map((name) =>
                window.caches
                    .open(name)
                    .then((cache) => Promise.allSettled([cache.delete("/"), cache.delete("/index.html")])),
            ),
        );
    } catch {
        // ignore cache errors
    }
}

function isDistinctServerBuild(serverSha: string | null | undefined): string | null {
    if (!serverSha) return null;
    const clean = serverSha.trim();
    if (!clean || clean === "dev" || CLIENT_BUILD_SHA === "dev") return null;
    if (clean.startsWith(CLIENT_BUILD_SHA) || CLIENT_BUILD_SHA.startsWith(clean)) return null;
    return clean.slice(0, 7);
}

let initialized = false;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
let reloadingForUpdate = false;
let pendingSwap = false;
let autoApplyUntilMs = typeof Date !== "undefined" ? Date.now() + RESUME_AUTO_APPLY_WINDOW_MS : 0;

function detectPushSupported(): boolean {
    if (typeof window === "undefined") return false;
    return (
        Boolean(window.isSecureContext) &&
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        typeof Notification !== "undefined"
    );
}

let snapshot: PwaSnapshot = {
    isStandalone: detectStandalone(),
    isIos: detectIos(),
    isSecureContext: typeof window !== "undefined" ? Boolean(window.isSecureContext) : false,
    isOnline: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
    canNativeInstall: false,
    swStatus: typeof navigator !== "undefined" && "serviceWorker" in navigator ? "idle" : "unsupported",
    updateReady: false,
    availableBuildSha: null,
    updateBannerDismissed: false,
    isUpdating: false,
    isApplyingUpdate: false,
    notificationPermission: readNotificationPermission(),
    doorbellAlertsEnabled: readBoolStorage(DOORBELL_ALERTS_KEY),
    detectionAlertsEnabled: readBoolStorage(DETECTION_ALERTS_KEY),
    pushSupported: detectPushSupported(),
    pushSubscribed: false,
    installBannerDismissed: readBoolStorage(DISMISS_KEY),
};

const listeners = new Set<() => void>();

function emit(patch: Partial<PwaSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) {
        listener();
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getSnapshot(): PwaSnapshot {
    return snapshot;
}

function syncStandaloneClass(standalone: boolean): void {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.pwaStandalone = standalone ? "true" : "false";
}

function canAutoApplyNow(): boolean {
    if (typeof document === "undefined") return false;
    if (document.visibilityState !== "visible") return false;
    if (recentlySwapped()) return false;
    return isLaunchSplashVisible() || Date.now() <= autoApplyUntilMs;
}

function performSingleReload(targetSha?: string | null): void {
    if (reloadingForUpdate) return;
    reloadingForUpdate = true;
    markSwappedNow(targetSha);
    emit({ isApplyingUpdate: true, updateReady: false, isUpdating: false });
    void purgeCachedHtmlShell().finally(() => {
        window.setTimeout(() => window.location.reload(), 140);
    });
}

function triggerSeamlessSwap(waiting: ServiceWorker, targetSha?: string | null): void {
    if (pendingSwap || reloadingForUpdate) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    pendingSwap = true;
    markSwappedNow(targetSha);

    setLaunchSplashStatus("Updating Sentinel…");
    emit({ isUpdating: false, isApplyingUpdate: true, updateReady: false });

    // On iOS/iPadOS standalone PWAs, controllerchange can occasionally be delayed or skipped even after
    // the waiting worker activates. Watch statechange AND arm a fallback reload so tapping Update always completes.
    const onStateChange = () => {
        if (waiting.state === "activated" || waiting.state === "redundant") {
            waiting.removeEventListener("statechange", onStateChange);
            performSingleReload(targetSha);
        }
    };
    waiting.addEventListener("statechange", onStateChange);

    // Let the themed Sentinel splash / update overlay paint smoothly before activating & reloading
    window.setTimeout(() => {
        try {
            waiting.postMessage({ type: "SKIP_WAITING" });
        } catch {
            performSingleReload(targetSha);
            return;
        }
        window.setTimeout(() => {
            if (!reloadingForUpdate) {
                waiting.removeEventListener("statechange", onStateChange);
                performSingleReload(targetSha);
            }
        }, 1800);
    }, 180);
}

/**
 * Called whenever the server reports its live `build_sha` (via WebSocket `hello` or `/api/v1/health`).
 * Detects server deploys within ~1 second even if the browser hasn't polled `sw.js` yet.
 */
export function notifyServerBuildSha(serverSha?: string | null): boolean {
    const nextShort = isDistinctServerBuild(serverSha);
    if (!nextShort) return false;
    if (alreadyAttemptedSwapForSha(nextShort)) return false;

    if (swRegistration) {
        void swRegistration.update().catch(() => undefined);
    }

    if (canAutoApplyNow()) {
        if (swRegistration?.waiting) {
            triggerSeamlessSwap(swRegistration.waiting, nextShort);
        } else {
            performSingleReload(nextShort);
        }
        return true;
    }

    const isNewerNotice = snapshot.availableBuildSha !== nextShort;
    emit({
        swStatus: swRegistration ? "update-ready" : snapshot.swStatus,
        updateReady: true,
        availableBuildSha: nextShort,
        ...(isNewerNotice ? { updateBannerDismissed: false } : {}),
        isUpdating: false,
    });
    return true;
}

export function dismissUpdateBanner(): void {
    emit({ updateBannerDismissed: true });
}

let healthCheckInFlight = false;

async function pollServerBuildHealth(): Promise<boolean> {
    if (typeof window === "undefined" || healthCheckInFlight) return false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
    healthCheckInFlight = true;
    try {
        const resp = await fetch("/api/v1/health", { cache: "no-store" });
        if (!resp.ok) return false;
        const data = (await resp.json()) as { build_sha?: string | null };
        return notifyServerBuildSha(data.build_sha);
    } catch {
        return false;
    } finally {
        healthCheckInFlight = false;
    }
}

function announceUpdatedBuildIfChanged(): void {
    if (typeof window === "undefined" || CLIENT_SHORT_SHA === "dev") return;
    try {
        const prev = window.localStorage.getItem(LAST_SEEN_BUILD_KEY);
        if (prev && prev !== CLIENT_SHORT_SHA) {
            window.localStorage.setItem(LAST_SEEN_BUILD_KEY, CLIENT_SHORT_SHA);
            window.setTimeout(() => {
                toast.ok(`Sentinel updated to ${CLIENT_SHORT_SHA}`);
            }, 900);
        } else if (!prev) {
            window.localStorage.setItem(LAST_SEEN_BUILD_KEY, CLIENT_SHORT_SHA);
        }
    } catch {
        // ignore storage errors
    }
}

async function refreshExistingPushState(reg: ServiceWorkerRegistration | null | undefined): Promise<void> {
    if (!reg || !("pushManager" in reg)) return;
    try {
        const sub = await reg.pushManager.getSubscription();
        emit({
            pushSupported: detectPushSupported(),
            pushSubscribed: Boolean(sub),
            notificationPermission: readNotificationPermission(),
        });
    } catch {
        // ignore unsupported contexts
    }
}

function watchRegistration(reg: ServiceWorkerRegistration | null | undefined): void {
    if (!reg) return;
    swRegistration = reg;
    void refreshExistingPushState(reg);

    const handleWaitingWorker = () => {
        if (reg.waiting && navigator.serviceWorker.controller) {
            if (recentlySwapped()) {
                // We just finished reloading from an update click; on iPadOS WebKit a lingering waiting
                // reference can briefly appear if another tab is open. Quietly nudge skipWaiting without
                // re-showing the "Update" badge in an infinite loop!
                try {
                    reg.waiting.postMessage({ type: "SKIP_WAITING" });
                } catch {
                    // ignore
                }
                emit({ swStatus: "active", updateReady: false, isUpdating: false, isApplyingUpdate: false });
                return;
            }
            if (canAutoApplyNow()) {
                // Seamless auto-update on app launch or foreground resume (never while hidden on iOS!)
                triggerSeamlessSwap(reg.waiting);
                return;
            }
            // User is actively mid-session: keep running smoothly without interrupting them,
            // and auto-apply on their next app resume/launch (or if they tap Reload).
            emit({
                swStatus: "update-ready",
                updateReady: true,
                updateBannerDismissed: false,
                isUpdating: false,
            });
        } else if (reg.active) {
            emit({ swStatus: "active", updateReady: false, isUpdating: false });
        }
    };

    handleWaitingWorker();

    reg.addEventListener("updatefound", () => {
        const installing = reg.installing;
        if (!installing) return;
        if (navigator.serviceWorker.controller) {
            emit({ isUpdating: true });
            if (isLaunchSplashVisible()) {
                setLaunchSplashStatus("Downloading update…");
            }
        }
        installing.addEventListener("statechange", () => {
            if (installing.state === "installed") {
                handleWaitingWorker();
            } else if (installing.state === "activated") {
                emit({ swStatus: "active", updateReady: false, isUpdating: false });
            } else if (installing.state === "redundant") {
                emit({ isUpdating: false });
            }
        });
    });
}

async function showLocalNotification(title: string, body: string, url = "/security"): Promise<void> {
    if (typeof window === "undefined" || typeof Notification === "undefined") return;
    if (Notification.permission !== "granted") return;

    const options: NotificationOptions & { renotify?: boolean } = {
        body,
        icon: "/icon-192.png",
        badge: "/favicon-32.png",
        tag: "sentinel-doorbell",
        data: { url },
    };

    try {
        const reg = swRegistration ?? (await navigator.serviceWorker?.ready);
        if (reg && typeof reg.showNotification === "function") {
            await reg.showNotification(title, options);
            return;
        }
    } catch {
        // fallback below
    }

    try {
        const note = new Notification(title, options);
        note.onclick = () => {
            window.focus();
            if (url && window.location.pathname !== url) {
                window.location.assign(url);
            }
            note.close();
        };
    } catch {
        // ignore notification errors on unsupported contexts
    }
}

export function initPwa(): void {
    if (initialized || typeof window === "undefined") return;
    initialized = true;

    syncStandaloneClass(detectStandalone());
    void clearAppBadge();
    announceUpdatedBuildIfChanged();

    // Clear unread badge & check for fresh server builds whenever Sentinel returns to foreground
    const onForegroundResume = () => {
        if (document.visibilityState !== "visible") return;
        void clearAppBadge();
        autoApplyUntilMs = Date.now() + RESUME_AUTO_APPLY_WINDOW_MS;
        void pollServerBuildHealth();
    };
    document.addEventListener("visibilitychange", onForegroundResume);
    window.addEventListener("pageshow", onForegroundResume);

    // Light periodic server build check while visible (every 2 min)
    window.setInterval(() => {
        if (document.visibilityState === "visible") {
            void pollServerBuildHealth();
        }
    }, HEALTH_POLL_INTERVAL_MS);
    void pollServerBuildHealth();

    // Capture Chromium install prompt early before React mounts
    window.addEventListener("beforeinstallprompt", (event) => {
        event.preventDefault();
        deferredPrompt = event as BeforeInstallPromptEvent;
        emit({ canNativeInstall: true });
    });

    window.addEventListener("appinstalled", () => {
        deferredPrompt = null;
        syncStandaloneClass(true);
        emit({ canNativeInstall: false, isStandalone: true });
    });

    window.addEventListener("online", () => emit({ isOnline: true }));
    window.addEventListener("offline", () => emit({ isOnline: false }));

    if (typeof window.matchMedia === "function") {
        const mq = window.matchMedia("(display-mode: standalone)");
        const handleDisplayChange = () => {
            const standalone = detectStandalone();
            syncStandaloneClass(standalone);
            emit({ isStandalone: standalone });
        };
        if (typeof mq.addEventListener === "function") {
            mq.addEventListener("change", handleDisplayChange);
        }
    }

    // Listen for live doorbell rings dispatched by wsClient
    window.addEventListener("sentinel:doorbell-ring", (event) => {
        if (!snapshot.doorbellAlertsEnabled) return;
        try {
            if (window.localStorage.getItem("sentinel.device.push_muted") === "1") return;
        } catch {
            // ignore storage errors
        }
        const custom = event as CustomEvent<{
            resource_id?: string | null;
            payload?: { name?: string; camera_name?: string; resource_name?: string };
        }>;
        const payload = custom.detail?.payload;
        const label = payload?.camera_name || payload?.resource_name || payload?.name || "Doorbell";
        const resourceId = custom.detail?.resource_id;
        const targetUrl = resourceId
            ? `/security?camera=${encodeURIComponent(resourceId)}&mode=live`
            : "/security";
        void showLocalNotification(`${label} is ringing`, "Tap to open live video and talk back.", targetUrl);
    });

    // Register Service Worker in production builds
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
        emit({ swStatus: "registering" });

        navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (reloadingForUpdate) return;
            // Never reload while backgrounded on iOS (prevents frozen black WebView snapshot)
            if (document.visibilityState !== "visible") return;
            if (!pendingSwap && recentlySwapped()) {
                // This controllerchange is the tail end of the reload we JUST completed (e.g. clients.claim()
                // settling on iPadOS WebKit). Never re-arm the Update banner!
                emit({ swStatus: "active", updateReady: false, isUpdating: false, isApplyingUpdate: false });
                return;
            }
            if (!pendingSwap && !canAutoApplyNow()) {
                emit({ swStatus: "update-ready", updateReady: true, isUpdating: false });
                return;
            }
            performSingleReload();
        });

        // Register immediately at boot (don't wait for window.load) so updates start checking
        // right behind the cached Sentinel launch splash with zero delay.
        navigator.serviceWorker
            .register("/sw.js", { scope: "/", updateViaCache: "none" })
            .then((reg) => {
                if (!reg) return;
                watchRegistration(reg);
                void reg.update().catch(() => undefined);
                window.setInterval(() => {
                    if (document.visibilityState === "visible") {
                        void reg.update().catch(() => undefined);
                    }
                }, 5 * 60_000);
                const checkWaitingOnResume = () => {
                    if (document.visibilityState === "visible") {
                        // Returning to Sentinel on phone: open a brief seamless auto-apply window
                        autoApplyUntilMs = Date.now() + RESUME_AUTO_APPLY_WINDOW_MS;
                        if (reg.waiting && navigator.serviceWorker.controller && !recentlySwapped()) {
                            triggerSeamlessSwap(reg.waiting, snapshot.availableBuildSha);
                            return;
                        }
                        void reg.update().catch(() => undefined);
                    }
                };
                document.addEventListener("visibilitychange", checkWaitingOnResume);
                window.addEventListener("pageshow", checkWaitingOnResume);
            })
            .catch(() => {
                emit({ swStatus: "error" });
            });
    }
}

export async function promptNativeInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
    if (!deferredPrompt) return "unavailable";
    try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        deferredPrompt = null;
        emit({ canNativeInstall: false });
        return choice.outcome;
    } catch {
        return "unavailable";
    }
}

export function applyPwaUpdate(): void {
    const targetSha = snapshot.availableBuildSha;
    if (swRegistration?.waiting) {
        triggerSeamlessSwap(swRegistration.waiting, targetSha);
        return;
    }
    performSingleReload(targetSha);
}

export async function checkForPwaUpdate(): Promise<"update-found" | "up-to-date" | "unavailable"> {
    const foundByHealth = await pollServerBuildHealth();
    if (foundByHealth) {
        return "update-found";
    }
    if (!swRegistration) return "unavailable";
    try {
        await swRegistration.update();
        if (swRegistration.waiting) {
            emit({
                swStatus: "update-ready",
                updateReady: true,
                updateBannerDismissed: false,
                isUpdating: false,
            });
            return "update-found";
        }
        return "up-to-date";
    } catch {
        return "unavailable";
    }
}

export function dismissInstallBanner(): void {
    try {
        window.localStorage.setItem(DISMISS_KEY, "true");
    } catch {
        // ignore
    }
    emit({ installBannerDismissed: true });
}

function writeBoolStorage(key: string, value: boolean): void {
    try {
        window.localStorage.setItem(key, value ? "true" : "false");
    } catch {
        // ignore
    }
}

async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
    if (swRegistration) return swRegistration;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
    try {
        const reg = await navigator.serviceWorker.ready;
        swRegistration = reg;
        return reg;
    } catch {
        return null;
    }
}

export async function syncBackgroundPushSubscription(opts: {
    notifyDoorbell: boolean;
    notifyDetections: boolean;
}): Promise<{
    permission: "granted" | "denied" | "unsupported";
    pushSubscribed: boolean;
}> {
    if (typeof window === "undefined" || typeof Notification === "undefined") {
        emit({
            notificationPermission: "unsupported",
            doorbellAlertsEnabled: false,
            detectionAlertsEnabled: false,
        });
        return { permission: "unsupported", pushSubscribed: false };
    }

    let perm = Notification.permission;
    if (perm === "default") {
        perm = await Notification.requestPermission();
    }
    if (perm !== "granted") {
        writeBoolStorage(DOORBELL_ALERTS_KEY, false);
        writeBoolStorage(DETECTION_ALERTS_KEY, false);
        emit({
            notificationPermission: perm,
            doorbellAlertsEnabled: false,
            detectionAlertsEnabled: false,
            pushSubscribed: false,
        });
        return { permission: "denied", pushSubscribed: false };
    }

    writeBoolStorage(DOORBELL_ALERTS_KEY, opts.notifyDoorbell);
    writeBoolStorage(DETECTION_ALERTS_KEY, opts.notifyDetections);

    let pushSubscribed = false;
    const reg = await ensureServiceWorkerRegistration();
    if (reg && "pushManager" in reg && detectPushSupported()) {
        try {
            let sub = await reg.pushManager.getSubscription();
            if (!sub) {
                const { public_key } = await api.vapidPublicKey();
                sub = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: base64UrlToUint8Array(public_key),
                });
            }
            const p256dhBuf = sub.getKey("p256dh");
            const authBuf = sub.getKey("auth");
            if (p256dhBuf && authBuf) {
                await api.subscribePush({
                    endpoint: sub.endpoint,
                    p256dh: arrayBufferToBase64Url(p256dhBuf),
                    auth: arrayBufferToBase64Url(authBuf),
                    device_label: detectFriendlyDeviceLabel(),
                    notify_doorbell: opts.notifyDoorbell,
                    notify_detections: opts.notifyDetections,
                });
                pushSubscribed = true;
            }
        } catch {
            // Fall back cleanly to foreground/local notifications if PushManager unavailable (e.g. dev mode)
        }
    }

    emit({
        notificationPermission: perm,
        doorbellAlertsEnabled: opts.notifyDoorbell,
        detectionAlertsEnabled: opts.notifyDetections,
        pushSubscribed,
    });
    return { permission: "granted", pushSubscribed };
}

export async function enableDoorbellAlerts(): Promise<"granted" | "denied" | "unsupported"> {
    const res = await syncBackgroundPushSubscription({
        notifyDoorbell: true,
        notifyDetections: snapshot.detectionAlertsEnabled,
    });
    return res.permission;
}

export async function disableDoorbellAlerts(): Promise<void> {
    writeBoolStorage(DOORBELL_ALERTS_KEY, false);
    if (!snapshot.detectionAlertsEnabled) {
        await unsubscribeAllBackgroundPush();
    } else if (snapshot.pushSubscribed) {
        await syncBackgroundPushSubscription({
            notifyDoorbell: false,
            notifyDetections: true,
        });
    } else {
        emit({ doorbellAlertsEnabled: false });
    }
}

export async function setDetectionAlertsEnabled(
    enabled: boolean,
): Promise<"granted" | "denied" | "unsupported"> {
    if (!enabled) {
        writeBoolStorage(DETECTION_ALERTS_KEY, false);
        if (!snapshot.doorbellAlertsEnabled) {
            await unsubscribeAllBackgroundPush();
        } else if (snapshot.pushSubscribed) {
            await syncBackgroundPushSubscription({
                notifyDoorbell: true,
                notifyDetections: false,
            });
        } else {
            emit({ detectionAlertsEnabled: false });
        }
        return snapshot.notificationPermission === "granted" ? "granted" : "denied";
    }
    const res = await syncBackgroundPushSubscription({
        notifyDoorbell: snapshot.doorbellAlertsEnabled,
        notifyDetections: true,
    });
    return res.permission;
}

export async function unsubscribeAllBackgroundPush(): Promise<void> {
    writeBoolStorage(DOORBELL_ALERTS_KEY, false);
    writeBoolStorage(DETECTION_ALERTS_KEY, false);
    const reg = await ensureServiceWorkerRegistration();
    if (reg && "pushManager" in reg) {
        try {
            const sub = await reg.pushManager.getSubscription();
            if (sub) {
                const endpoint = sub.endpoint;
                await sub.unsubscribe().catch(() => undefined);
                await api.unsubscribePush(endpoint).catch(() => undefined);
            }
        } catch {
            // ignore
        }
    }
    emit({
        doorbellAlertsEnabled: false,
        detectionAlertsEnabled: false,
        pushSubscribed: false,
    });
}

export async function sendTestDoorbellNotification(): Promise<PushDispatchReport | null> {
    if (snapshot.pushSubscribed) {
        try {
            const report = await api.sendTestPush();
            if (report.delivered > 0) {
                return report;
            }
        } catch {
            // fall through to local notification
        }
    }
    await showLocalNotification(
        "Sentinel notifications ready",
        "Doorbell rings will appear here. Tap to jump straight to Cameras.",
        "/security",
    );
    return null;
}

export function usePwa(): PwaSnapshot {
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
