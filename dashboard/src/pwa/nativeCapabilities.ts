import { api, type AuthSessionInfo, type PasskeySummary } from "../api/client";
import { getMobilePrefs } from "./mobilePreferences";

// ── Base64URL helpers for WebAuthn & Web Push VAPID keys ─────────────────────

export function base64UrlToUint8Array(base64url: string): Uint8Array<ArrayBuffer> {
    const padding = "=".repeat((4 - (base64url.length % 4)) % 4);
    const base64 = (base64url + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = window.atob(base64);
    const buf = new ArrayBuffer(raw.length);
    const out = new Uint8Array(buf);
    for (let i = 0; i < raw.length; i += 1) {
        out[i] = raw.charCodeAt(i);
    }
    return out;
}

export function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i += 1) {
        binary += String.fromCharCode(bytes[i] ?? 0);
    }
    return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

// ── App Icon Badge API (iOS Home Screen PWA + macOS Dock) ────────────────────

export async function setAppBadge(count: number): Promise<void> {
    if (typeof navigator === "undefined") return;
    const nav = navigator as Navigator & {
        setAppBadge?: (contents?: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
    };
    try {
        if (count > 0 && typeof nav.setAppBadge === "function") {
            await nav.setAppBadge(count);
        } else if (count <= 0 && typeof nav.clearAppBadge === "function") {
            await nav.clearAppBadge();
        }
    } catch {
        // ignore unsupported contexts
    }
}

export async function clearAppBadge(): Promise<void> {
    await setAppBadge(0);
    if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
        navigator.serviceWorker.controller.postMessage({ type: "CLEAR_BADGE" });
    }
}

// ── Native Share Sheet (iOS AirDrop / Messages / Save to Photos) ─────────────

export function canNativeShare(): boolean {
    return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

export async function shareNativeOrCopy(payload: {
    title: string;
    text?: string;
    url?: string;
    files?: File[];
}): Promise<"shared" | "copied" | "cancelled"> {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        try {
            if (payload.files && payload.files.length > 0) {
                const canShareFiles =
                    typeof navigator.canShare === "function" && navigator.canShare({ files: payload.files });
                if (canShareFiles) {
                    await navigator.share({
                        title: payload.title,
                        text: payload.text,
                        files: payload.files,
                    });
                    return "shared";
                }
            }
            await navigator.share({
                title: payload.title,
                text: payload.text,
                url: payload.url,
            });
            return "shared";
        } catch (err) {
            if (err instanceof DOMException && err.name === "AbortError") {
                return "cancelled";
            }
        }
    }

    const fallbackText = [payload.title, payload.text, payload.url].filter(Boolean).join("\n");
    if (fallbackText && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fallbackText);
        return "copied";
    }
    return "cancelled";
}

// ── Real Cross-Platform Haptics (Android vibrate + iOS 17.4+ / iOS 26+ Native Switch) ──

export type HapticStyle = "light" | "medium" | "heavy" | "success" | "warning" | "error";

const IOS_HAPTIC_INPUT_ID = "sentinel-ios-taptic-switch-input";
const IOS_HAPTIC_LABEL_ID = "sentinel-ios-taptic-switch-label";
let iosHapticLabel: HTMLLabelElement | null = null;
let lastIosHapticTs = 0;

export function isLikelyIosTouchDevice(): boolean {
    if (typeof window === "undefined" || typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    if (/iPhone|iPad|iPod/i.test(ua)) return true;
    return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

function ensureIosTapticSwitch(): HTMLLabelElement | null {
    if (typeof document === "undefined" || !document.body) return null;
    if (iosHapticLabel && document.body.contains(iosHapticLabel)) {
        return iosHapticLabel;
    }
    const existingLabel = document.getElementById(IOS_HAPTIC_LABEL_ID);
    const existingInput = document.getElementById(IOS_HAPTIC_INPUT_ID);
    if (existingLabel instanceof HTMLLabelElement && existingInput instanceof HTMLInputElement) {
        iosHapticLabel = existingLabel;
        return iosHapticLabel;
    }

    // Verified Safari 17.4–26.1 pattern: separate `<input id type="checkbox" switch>` + `<label htmlFor>`
    // with `display: none` (no `pointer-events: none` or `contain: strict` which suppresses WebKit activation).
    // Note: iOS 26.2+ also requires direct user taps on native `<input type="checkbox" switch>` overlays
    // (handled by `IosSwitch` and `HapticTapButton` in `ui.tsx`).
    const input = document.createElement("input");
    input.id = IOS_HAPTIC_INPUT_ID;
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.setAttribute("aria-hidden", "true");
    input.tabIndex = -1;
    input.style.display = "none";

    const label = document.createElement("label");
    label.id = IOS_HAPTIC_LABEL_ID;
    label.htmlFor = IOS_HAPTIC_INPUT_ID;
    label.setAttribute("aria-hidden", "true");
    label.style.display = "none";

    document.body.appendChild(input);
    document.body.appendChild(label);
    iosHapticLabel = label;
    return label;
}

function fireIosTapticPulse(): void {
    const label = ensureIosTapticSwitch();
    if (!label) return;
    try {
        label.click();
    } catch {
        // ignore unsupported browser errors
    }
}

export function hapticTap(styleOrMs: HapticStyle | number = "light"): void {
    if (!getMobilePrefs().hapticsEnabled) return;
    if (typeof navigator === "undefined") return;

    // 0. Native iOS WKWebView bridge hook (fires real UIImpactFeedbackGenerator / UISelectionFeedbackGenerator)
    if (typeof window !== "undefined") {
        const webkitBridge = (
            window as Window & {
                webkit?: {
                    messageHandlers?: {
                        sentinelHaptic?: { postMessage?: (payload: string) => void };
                    };
                };
            }
        ).webkit?.messageHandlers?.sentinelHaptic;
        if (typeof webkitBridge?.postMessage === "function") {
            try {
                webkitBridge.postMessage(typeof styleOrMs === "number" ? "light" : styleOrMs);
                return;
            } catch {
                // fall through to browser haptics
            }
        }
    }

    // 1. Android / Chrome Vibration API
    if (typeof navigator.vibrate === "function") {
        try {
            if (typeof styleOrMs === "number") {
                navigator.vibrate(styleOrMs);
                return;
            }
            const pattern: number | number[] =
                styleOrMs === "light"
                    ? 10
                    : styleOrMs === "medium"
                      ? 18
                      : styleOrMs === "heavy"
                        ? 26
                        : styleOrMs === "success"
                          ? [10, 42, 16]
                          : styleOrMs === "warning"
                            ? [16, 48, 16]
                            : [24, 40, 24, 40, 24];
            navigator.vibrate(pattern);
            return;
        } catch {
            // fall through to iOS check
        }
    }

    // 2. Programmatic iOS Safari 17.4–26.1 fallback via hidden `<label htmlFor>` + `<input type="checkbox" switch>`
    if (!isLikelyIosTouchDevice()) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - lastIosHapticTs < 24) return;
    lastIosHapticTs = now;

    fireIosTapticPulse();
    if (styleOrMs === "success" || styleOrMs === "warning" || styleOrMs === "error") {
        window.setTimeout(() => {
            fireIosTapticPulse();
        }, 65);
    }
}

// ── Synthesized Sub-Millisecond Tactile Detent Audio (Web Audio API) ──────────
// Opt-in mechanical watch-crown / Leica detent click for iOS PWAs where Apple restricts
// continuous per-tick Taptic Engine pulses during drag gestures.

export const TACTILE_TICK_AUDIO_PREF_KEY = "sentinel.cameras.tactile_tick_audio.v1";

let tactileAudioCtx: AudioContext | null = null;
let lastTactileTickTs = 0;

export function getTactileTickAudioEnabled(): boolean {
    if (typeof window === "undefined") return false;
    try {
        return window.localStorage.getItem(TACTILE_TICK_AUDIO_PREF_KEY) === "1";
    } catch {
        return false;
    }
}

export function setTactileTickAudioEnabled(enabled: boolean): void {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(TACTILE_TICK_AUDIO_PREF_KEY, enabled ? "1" : "0");
    } catch {
        // ignore storage quota errors
    }
}

function getOrCreateTactileAudioCtx(): AudioContext | null {
    if (typeof window === "undefined") return null;
    const AudioCtx =
        window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!tactileAudioCtx) {
        try {
            tactileAudioCtx = new AudioCtx();
        } catch {
            return null;
        }
    }
    if (tactileAudioCtx.state === "suspended") {
        void tactileAudioCtx.resume().catch(() => undefined);
    }
    return tactileAudioCtx;
}

/** Plays a whisper-quiet 3ms machined mechanical click (minor tick vs deeper event detent). */
export function playTactileTick(kind: "tick" | "detent" = "tick"): void {
    if (!getTactileTickAudioEnabled()) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - lastTactileTickTs < 26) return;
    lastTactileTickTs = now;

    const ctx = getOrCreateTactileAudioCtx();
    if (!ctx) return;

    try {
        const t0 = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const filter = ctx.createBiquadFilter();

        filter.type = "bandpass";
        filter.frequency.setValueAtTime(kind === "detent" ? 1_250 : 2_100, t0);
        filter.Q.setValueAtTime(kind === "detent" ? 2.4 : 3.2, t0);

        osc.type = "triangle";
        osc.frequency.setValueAtTime(kind === "detent" ? 520 : 880, t0);
        osc.frequency.exponentialRampToValueAtTime(kind === "detent" ? 130 : 240, t0 + 0.008);

        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(kind === "detent" ? 0.14 : 0.075, t0 + 0.0012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + (kind === "detent" ? 0.014 : 0.009));

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);

        osc.start(t0);
        osc.stop(t0 + 0.018);
    } catch {
        // ignore audio context restrictions
    }
}

// ── WebAuthn Passkeys (Face ID / Touch ID / Platform Biometrics) ─────────────

export function isPasskeySupported(): boolean {
    return (
        typeof window !== "undefined" &&
        Boolean(window.isSecureContext) &&
        typeof window.PublicKeyCredential !== "undefined" &&
        typeof navigator.credentials?.create === "function" &&
        typeof navigator.credentials?.get === "function"
    );
}

export function detectFriendlyDeviceLabel(): string {
    if (typeof navigator === "undefined") return "This Device";
    const ua = navigator.userAgent || "";
    if (/iPhone/i.test(ua)) return "iPhone Face ID";
    if (/iPad/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
        return "iPad";
    }
    if (/Macintosh|Mac OS X/i.test(ua)) return "Mac Touch ID";
    if (/Android/i.test(ua)) return "Android Passkey";
    if (/Windows/i.test(ua)) return "Windows Hello";
    return "Browser Passkey";
}

export async function registerDevicePasskey(label?: string): Promise<PasskeySummary> {
    if (!isPasskeySupported()) {
        throw new Error("Passkeys require HTTPS and a WebAuthn-capable browser (Safari, Chrome, Edge).");
    }
    const { challenge_id, options } = await api.startPasskeyRegister();
    const rawOpts = options as {
        challenge: string;
        rp: PublicKeyCredentialRpEntity;
        user: { id: string; name: string; displayName: string };
        pubKeyCredParams: PublicKeyCredentialParameters[];
        timeout?: number;
        attestation?: AttestationConveyancePreference;
        excludeCredentials?: Array<{ type: "public-key"; id: string }>;
        authenticatorSelection?: AuthenticatorSelectionCriteria;
    };

    const publicKey: PublicKeyCredentialCreationOptions = {
        challenge: base64UrlToUint8Array(rawOpts.challenge),
        rp: rawOpts.rp,
        user: {
            id: base64UrlToUint8Array(rawOpts.user.id),
            name: rawOpts.user.name,
            displayName: rawOpts.user.displayName,
        },
        pubKeyCredParams: rawOpts.pubKeyCredParams,
        timeout: rawOpts.timeout ?? 120_000,
        attestation: rawOpts.attestation ?? "none",
        excludeCredentials: (rawOpts.excludeCredentials ?? []).map((c) => ({
            type: "public-key",
            id: base64UrlToUint8Array(c.id),
        })),
        authenticatorSelection: rawOpts.authenticatorSelection,
    };

    const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
    if (!cred) {
        throw new Error("Passkey registration was cancelled.");
    }
    const resp = cred.response as AuthenticatorAttestationResponse;
    const transports = typeof resp.getTransports === "function" ? (resp.getTransports() ?? []) : ["internal"];

    return api.finishPasskeyRegister({
        challenge_id,
        credential_id: cred.id,
        client_data_json: arrayBufferToBase64Url(resp.clientDataJSON),
        attestation_object: arrayBufferToBase64Url(resp.attestationObject),
        label: label?.trim() || detectFriendlyDeviceLabel(),
        transports,
    });
}

export async function loginWithDevicePasskey(username?: string): Promise<AuthSessionInfo> {
    if (!isPasskeySupported()) {
        throw new Error("Passkeys are not supported in this browser context.");
    }
    const { challenge_id, options } = await api.startPasskeyLogin(username);
    const rawOpts = options as {
        challenge: string;
        rpId: string;
        timeout?: number;
        userVerification?: UserVerificationRequirement;
        allowCredentials?: Array<{ type: "public-key"; id: string }>;
    };

    const publicKey: PublicKeyCredentialRequestOptions = {
        challenge: base64UrlToUint8Array(rawOpts.challenge),
        rpId: rawOpts.rpId,
        timeout: rawOpts.timeout ?? 120_000,
        userVerification: rawOpts.userVerification ?? "preferred",
        allowCredentials: (rawOpts.allowCredentials ?? []).map((c) => ({
            type: "public-key",
            id: base64UrlToUint8Array(c.id),
        })),
    };

    const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
    if (!cred) {
        throw new Error("Passkey sign-in was cancelled.");
    }
    const resp = cred.response as AuthenticatorAssertionResponse;

    return api.finishPasskeyLogin({
        challenge_id,
        credential_id: cred.id,
        client_data_json: arrayBufferToBase64Url(resp.clientDataJSON),
        authenticator_data: arrayBufferToBase64Url(resp.authenticatorData),
        signature: arrayBufferToBase64Url(resp.signature),
    });
}
