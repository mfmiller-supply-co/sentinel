import { useSyncExternalStore } from "react";
import { api, type PushDispatchReport } from "../api/client";
import {
    arrayBufferToBase64Url,
    base64UrlToUint8Array,
    clearAppBadge,
    detectFriendlyDeviceLabel,
} from "./nativeCapabilities";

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
const RESUME_AUTO_APPLY_WINDOW_MS = 8_000;
const POST_SWAP_COOLDOWN_MS = 20_000;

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

function markSwappedNow(): void {
    if (typeof window === "undefined") return;
    try {
        window.sessionStorage.setItem(SWAP_GUARD_KEY, String(Date.now()));
    } catch {
        // ignore storage errors
    }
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

function performSingleReload(): void {
    if (reloadingForUpdate) return;
    reloadingForUpdate = true;
    markSwappedNow();
    emit({ isApplyingUpdate: true, updateReady: false, isUpdating: false });
    window.setTimeout(() => window.location.reload(), 160);
}

function triggerSeamlessSwap(waiting: ServiceWorker): void {
    if (pendingSwap || reloadingForUpdate) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    pendingSwap = true;
    markSwappedNow();

    setLaunchSplashStatus("Updating Sentinel…");
    emit({ isUpdating: false, isApplyingUpdate: true, updateReady: false });

    // On iOS/iPadOS standalone PWAs, controllerchange can occasionally be delayed or skipped even after
    // the waiting worker activates. Watch statechange AND arm a fallback reload so tapping Update always completes.
    const onStateChange = () => {
        if (waiting.state === "activated" || waiting.state === "redundant") {
            waiting.removeEventListener("statechange", onStateChange);
            performSingleReload();
        }
    };
    waiting.addEventListener("statechange", onStateChange);

    // Let the themed Sentinel splash / update overlay paint smoothly before activating & reloading
    window.setTimeout(() => {
        try {
            waiting.postMessage({ type: "SKIP_WAITING" });
        } catch {
            performSingleReload();
            return;
        }
        window.setTimeout(() => {
            if (!reloadingForUpdate) {
                waiting.removeEventListener("statechange", onStateChange);
                performSingleReload();
            }
        }, 1800);
    }, 180);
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
            // and auto-apply on their next app resume/launch (or if they tap Update Now).
            emit({ swStatus: "update-ready", updateReady: true, isUpdating: false });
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

    // Clear unread badge whenever the user brings Sentinel to the foreground
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            void clearAppBadge();
        }
    });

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
                    void reg.update().catch(() => undefined);
                }, 30 * 60_000);
                document.addEventListener("visibilitychange", () => {
                    if (document.visibilityState === "visible") {
                        // Returning to Sentinel on phone: open a brief seamless auto-apply window
                        autoApplyUntilMs = Date.now() + RESUME_AUTO_APPLY_WINDOW_MS;
                        if (reg.waiting && navigator.serviceWorker.controller && !recentlySwapped()) {
                            triggerSeamlessSwap(reg.waiting);
                            return;
                        }
                        void reg.update().catch(() => undefined);
                    }
                });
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
    if (swRegistration?.waiting) {
        triggerSeamlessSwap(swRegistration.waiting);
        return;
    }
    performSingleReload();
}

export async function checkForPwaUpdate(): Promise<"update-found" | "up-to-date" | "unavailable"> {
    if (!swRegistration) return "unavailable";
    try {
        await swRegistration.update();
        if (swRegistration.waiting) {
            emit({ swStatus: "update-ready", updateReady: true, isUpdating: false });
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
