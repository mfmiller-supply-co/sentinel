import { api, type AuthSessionInfo, type PasskeySummary } from "../api/client";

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

// ── Subtle Haptic Feedback (Android / Chrome; safe no-op on iOS) ─────────────

export function hapticTap(ms = 12): void {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        try {
            navigator.vibrate(ms);
        } catch {
            // ignore
        }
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
