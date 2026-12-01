import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Eye, EyeOff, Fingerprint, Loader2 } from "lucide-react";
import { z } from "zod";
import { api, setCsrfToken, type AuthSessionInfo } from "../api/client";
import { SentinelLogo } from "../components/SentinelLogo";
import { StatusDot } from "../components/ui";
import { hapticTap, isPasskeySupported, loginWithDevicePasskey } from "../pwa/nativeCapabilities";

const usernameSchema = z.string().trim().min(3, "Username must be at least 3 characters");
const passwordSchema = z.string().min(8, "Password must be at least 8 characters");

export function AuthPage({
    setupRequired,
    hasPasskeys = false,
    onAuthenticated,
}: {
    setupRequired: boolean;
    hasPasskeys?: boolean;
    onAuthenticated: (session: AuthSessionInfo) => void;
}) {
    const [username, setUsername] = useState(() => (setupRequired ? "admin" : ""));
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [passkeyBusy, setPasskeyBusy] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);

    const canUsePasskey = !setupRequired && hasPasskeys && isPasskeySupported();

    const usernameRef = useRef<HTMLInputElement | null>(null);
    const passwordRef = useRef<HTMLInputElement | null>(null);

    const handlePasskeySignIn = async () => {
        if (passkeyBusy || isSubmitting) return;
        hapticTap();
        setSubmitError(null);
        setPasskeyBusy(true);
        try {
            const rawUsername = (usernameRef.current?.value ?? username).trim();
            const session = await loginWithDevicePasskey(rawUsername || undefined);
            setCsrfToken(session.csrf_token);
            onAuthenticated(session);
        } catch (err) {
            if (err instanceof DOMException && err.name === "NotAllowedError") {
                setSubmitError("Face ID / Passkey prompt was cancelled.");
            } else {
                setSubmitError(err instanceof Error ? err.message : "Passkey sign-in failed");
            }
        } finally {
            setPasskeyBusy(false);
        }
    };

    const submitLogin = async () => {
        if (isSubmitting) return;
        setSubmitError(null);

        // Read directly from DOM inputs as fallback so iOS Keychain / password-manager autofill
        // works even when autofill skips synthetic React change events before Enter/Go.
        const rawUsername = usernameRef.current?.value ?? username;
        const rawPassword = passwordRef.current?.value ?? password;

        const u = usernameSchema.safeParse(rawUsername);
        if (!u.success) {
            setSubmitError(u.error.issues[0]?.message ?? "Invalid username");
            usernameRef.current?.focus();
            return;
        }
        const p = passwordSchema.safeParse(rawPassword);
        if (!p.success) {
            setSubmitError(p.error.issues[0]?.message ?? "Invalid password");
            passwordRef.current?.focus();
            return;
        }

        setIsSubmitting(true);
        try {
            const session = setupRequired
                ? await api.authSetup(u.data, p.data)
                : await api.authLogin(u.data, p.data);
            setCsrfToken(session.csrf_token);
            onAuthenticated(session);
        } catch (err) {
            setSubmitError(err instanceof Error ? err.message : "Authentication failed");
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        e.stopPropagation();
        void submitLogin();
    };

    const handleUsernameKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const currentPassword = passwordRef.current?.value ?? password;
        if (currentPassword.length > 0) {
            void submitLogin();
        } else {
            passwordRef.current?.focus();
        }
    };

    const handlePasswordKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        void submitLogin();
    };

    return (
        <div className="safe-pt safe-pb relative flex min-h-full items-center justify-center overflow-hidden px-5 py-8">
            <div className="relative w-full max-w-[420px]">
                <div className="sentinel-surface-card rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-7 shadow-[var(--shadow-md)] backdrop-blur-xl sm:p-9">
                    <div className="flex flex-col items-center text-center">
                        <SentinelLogo size={64} />
                        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                            {setupRequired ? "Welcome to Sentinel" : "Sentinel"}
                        </h1>
                        <p className="mt-1 text-[14px] text-[var(--text-muted)]">
                            {setupRequired
                                ? "Create your owner account to initialize this household hub"
                                : "Household Control Plane"}
                        </p>
                    </div>

                    <form
                        method="post"
                        action={setupRequired ? "/api/v1/auth/setup" : "/api/v1/auth/login"}
                        onSubmit={handleSubmit}
                        noValidate
                        className="mt-7 space-y-4"
                    >
                        <div>
                            <label
                                htmlFor="username"
                                className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]"
                            >
                                Username
                            </label>
                            <input
                                ref={usernameRef}
                                id="username"
                                name="username"
                                type="text"
                                autoComplete="username webauthn"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                                enterKeyHint="next"
                                placeholder={setupRequired ? "admin" : "Enter username"}
                                value={username}
                                onChange={(e) => {
                                    setUsername(e.target.value);
                                    if (submitError) setSubmitError(null);
                                }}
                                onKeyDown={handleUsernameKeyDown}
                                className="h-12 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 text-[16px] text-[var(--text-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>

                        <div>
                            <label
                                htmlFor="password"
                                className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]"
                            >
                                Password
                            </label>
                            <div className="relative">
                                <input
                                    ref={passwordRef}
                                    id="password"
                                    name="password"
                                    type={showPassword ? "text" : "password"}
                                    autoComplete={setupRequired ? "new-password" : "current-password"}
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                    spellCheck={false}
                                    enterKeyHint="go"
                                    value={password}
                                    onChange={(e) => {
                                        setPassword(e.target.value);
                                        if (submitError) setSubmitError(null);
                                    }}
                                    onKeyDown={handlePasswordKeyDown}
                                    className="h-12 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-12 pl-4 text-[16px] text-[var(--text-primary)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                                />
                                <button
                                    type="button"
                                    tabIndex={-1}
                                    onClick={() => setShowPassword((v) => !v)}
                                    aria-label={showPassword ? "Hide password" : "Show password"}
                                    className="absolute top-1/2 right-1.5 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    {showPassword ? (
                                        <EyeOff className="h-4.5 w-4.5" />
                                    ) : (
                                        <Eye className="h-4.5 w-4.5" />
                                    )}
                                </button>
                            </div>
                        </div>

                        {submitError && (
                            <div
                                role="alert"
                                className="rounded-xl border border-[var(--status-err)]/25 bg-[var(--status-err-bg)] px-4 py-3 text-[13.5px] text-[var(--status-err)]"
                            >
                                {submitError}
                            </div>
                        )}

                        <button
                            type="submit"
                            disabled={isSubmitting || passkeyBusy}
                            className="mt-2 flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[15.5px] font-semibold text-[var(--accent-fg)] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_8px_rgba(0,0,0,0.2)] transition-all active:scale-[0.98] hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {isSubmitting && <Loader2 className="h-4.5 w-4.5 animate-spin" />}
                            <span>
                                {isSubmitting
                                    ? "Signing in…"
                                    : setupRequired
                                      ? "Initialize Sentinel"
                                      : "Sign In"}
                            </span>
                        </button>

                        {canUsePasskey && (
                            <button
                                type="button"
                                disabled={passkeyBusy || isSubmitting}
                                onClick={() => void handlePasskeySignIn()}
                                className="flex h-12 w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)]/80 px-5 text-[15px] font-semibold text-[var(--text-primary)] transition-all hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                {passkeyBusy ? (
                                    <Loader2 className="h-4.5 w-4.5 animate-spin text-[var(--accent)]" />
                                ) : (
                                    <Fingerprint className="h-5 w-5 text-[var(--accent)]" />
                                )}
                                <span>
                                    {passkeyBusy ? "Verifying Face ID…" : "Sign in with Face ID / Passkey"}
                                </span>
                            </button>
                        )}
                    </form>

                    <div className="mt-6 flex items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                        <StatusDot tone="ok" />
                        <span>Private · Local-First</span>
                    </div>
                </div>
            </div>
        </div>
    );
}
