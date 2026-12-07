import type { ApiErrorEnvelope } from "./typesCore";

let csrfToken = "";

export function setCsrfToken(token: string): void {
    csrfToken = token;
}

export function getCsrfToken(): string {
    return csrfToken;
}

export class SentinelApiError extends Error {
    public readonly status: number;
    public readonly code: string;
    public readonly correlationId: string;
    public readonly confirmationToken?: string;
    public readonly reason?: string;

    public constructor(status: number, envelope: Partial<ApiErrorEnvelope>) {
        super(envelope.message ?? `Request failed with HTTP ${status}`);
        this.name = "SentinelApiError";
        this.status = status;
        this.code = envelope.code ?? "request_failed";
        this.correlationId = envelope.correlation_id ?? "";
        this.confirmationToken = envelope.confirmation_token ?? undefined;
        this.reason = envelope.reason ?? undefined;
    }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
    }
    const method = (init.method ?? "GET").toUpperCase();
    if (csrfToken && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        headers.set("X-CSRF-Token", csrfToken);
    }

    const resp = await fetch(path, {
        ...init,
        headers,
        credentials: "same-origin",
        redirect: "manual",
    });

    // When a Zero Trust edge proxy (e.g. Cloudflare Access) intercepts an API call from
    // an offline-cached PWA shell and returns a 302 redirect to the edge login portal,
    // follow it via top-level navigation bypassing the SW cache so the user lands cleanly
    // on the Access login prompt instead of seeing an "unreachable" network error.
    if (resp.type === "opaqueredirect" || (resp.status >= 300 && resp.status < 400)) {
        if (typeof window !== "undefined") {
            const now = Date.now();
            let lastTs = 0;
            try {
                lastTs = Number(window.sessionStorage.getItem("sentinel_edge_auth_ts") || "0");
            } catch {
                // ignore storage restrictions
            }
            if (!Number.isFinite(lastTs) || now - lastTs > 8_000) {
                try {
                    window.sessionStorage.setItem("sentinel_edge_auth_ts", String(now));
                } catch {
                    // ignore
                }
                const target = new URL(window.location.href);
                target.searchParams.set("cf_auth", "1");
                window.location.assign(target.toString());
            }
        }
        throw new SentinelApiError(401, {
            code: "edge_auth_required",
            message: "Redirecting to Zero Trust sign-in…",
        });
    }

    if (resp.status === 204) {
        return undefined as T;
    }

    const text = await resp.text();
    let parsed: unknown = undefined;
    if (text) {
        try {
            parsed = JSON.parse(text) as unknown;
        } catch {
            if (!resp.ok) {
                throw new SentinelApiError(resp.status, {
                    code: `http_${resp.status}`,
                    message: text.slice(0, 260),
                });
            }
            throw new SentinelApiError(resp.status, {
                code: "invalid_response",
                message: "Server returned a non-JSON response",
            });
        }
    }

    if (!resp.ok) {
        throw new SentinelApiError(resp.status, (parsed ?? {}) as Partial<ApiErrorEnvelope>);
    }

    return parsed as T;
}
