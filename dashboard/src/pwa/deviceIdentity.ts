const DEVICE_ID_STORAGE_KEY = "sentinel.device.id.v1";

export type LinkedDeviceKind = "iphone" | "ipad" | "mac" | "android" | "tablet" | "desktop" | "tv";

export interface LocalDeviceIdentity {
    device_id: string;
    device_name: string;
    device_kind: LinkedDeviceKind;
    platform: string;
    browser: string;
    is_pwa: boolean;
}

function generateDeviceId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `dev-${crypto.randomUUID()}`;
    }
    const rand = Math.random().toString(36).slice(2, 12);
    const ts = Date.now().toString(36);
    return `dev-${ts}-${rand}`;
}

export function getOrCreateDeviceId(): string {
    if (typeof window === "undefined") return "dev-server";
    try {
        const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim();
        if (existing && existing.length >= 6 && existing.length <= 72) {
            return existing;
        }
        const created = generateDeviceId();
        window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
        return created;
    } catch {
        return generateDeviceId();
    }
}

export function detectIsStandalonePwa(): boolean {
    if (typeof window === "undefined") return false;
    const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    const mqStandalone =
        typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
    return iosStandalone || mqStandalone;
}

function detectBrowser(ua: string): string {
    if (/Edg\//i.test(ua) || /EdgiOS/i.test(ua)) return "Edge";
    if (/CriOS/i.test(ua) || (/Chrome\//i.test(ua) && !/Edg\//i.test(ua))) return "Chrome";
    if (/FxiOS/i.test(ua) || /Firefox\//i.test(ua)) return "Firefox";
    if (/Safari\//i.test(ua)) return "Safari";
    return "Browser";
}

function detectHardware(ua: string): {
    kind: LinkedDeviceKind;
    platform: string;
    defaultName: string;
} {
    const touchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0;
    const navPlatform = typeof navigator !== "undefined" ? navigator.platform || "" : "";

    if (/iPhone/i.test(ua)) {
        return { kind: "iphone", platform: "iOS", defaultName: "iPhone" };
    }
    // Modern iPadOS Safari reports "Macintosh" in UA with maxTouchPoints > 1
    if (
        /iPad/i.test(ua) ||
        (/Macintosh/i.test(ua) && touchPoints > 1) ||
        (navPlatform === "MacIntel" && touchPoints > 1)
    ) {
        return { kind: "ipad", platform: "iPadOS", defaultName: "iPad" };
    }
    if (/AppleTV|SmartTV|SMART-TV|Tizen|Web0S/i.test(ua)) {
        return { kind: "tv", platform: "TV", defaultName: "Wall Display" };
    }
    if (/Android/i.test(ua)) {
        if (/Mobile/i.test(ua)) {
            return { kind: "android", platform: "Android", defaultName: "Android Phone" };
        }
        return { kind: "tablet", platform: "Android", defaultName: "Android Tablet" };
    }
    if (/Macintosh|Mac OS X/i.test(ua)) {
        return { kind: "mac", platform: "macOS", defaultName: "Mac" };
    }
    if (/Windows/i.test(ua)) {
        return { kind: "desktop", platform: "Windows", defaultName: "Windows PC" };
    }
    if (/Linux/i.test(ua)) {
        return { kind: "desktop", platform: "Linux", defaultName: "Linux Desktop" };
    }
    return { kind: "desktop", platform: "Web", defaultName: "Browser" };
}

export function getLocalDeviceIdentity(): LocalDeviceIdentity {
    const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
    const hw = detectHardware(ua);
    const browser = detectBrowser(ua);
    const is_pwa = detectIsStandalonePwa();
    return {
        device_id: getOrCreateDeviceId(),
        device_name: hw.defaultName,
        device_kind: hw.kind,
        platform: hw.platform,
        browser,
        is_pwa,
    };
}

const ROUTE_LABELS: Record<string, string> = {
    "/": "Home",
    "/security": "Cameras",
    "/climate": "Climate",
    "/lights": "Lights",
    "/appliances": "Appliances",
    "/automations": "Automations",
    "/house": "House",
    "/network": "Network",
    "/homekit": "HomeKit",
    "/system": "Settings",
    "/themes": "Themes",
    "/integrations": "Integrations",
    "/activity": "Activity",
    "/ai-api": "AI & API",
    "/trust": "Security & Trust",
    "/runtime": "Runtime",
    "/resources": "Devices",
    "/apps": "Apps",
    "/reader": "Reader",
    "/lab": "UI Lab",
};

export function formatRouteLabel(route?: string | null): string {
    if (!route || route === "/") return "Home";
    if (ROUTE_LABELS[route]) return ROUTE_LABELS[route];
    const firstSeg = `/${route.split("/").filter(Boolean)[0] ?? ""}`;
    if (ROUTE_LABELS[firstSeg]) return ROUTE_LABELS[firstSeg];
    const clean = route.replace(/^\//, "").split("/")[0] || "Home";
    return clean.charAt(0).toUpperCase() + clean.slice(1);
}
