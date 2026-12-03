import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, BarChart3, Sparkles, X } from "lucide-react";

/**
 * Seasonal December Spotlight Banner shown prominently on the Home dashboard
 * throughout December (month === 11). Uses zero Three.js imports so the Home
 * bundle stays feather-light; clicking opens `/stats?wrapped=1` which lazy-loads
 * the 3D WebGL Annual Home Wrapped deck.
 */
export function DecemberWrappedBanner({ householdName }: { householdName?: string }) {
    const navigate = useNavigate();
    const [{ isDecember, year }] = useState(() => {
        const now = new Date();
        return { isDecember: now.getMonth() === 11, year: now.getFullYear() };
    });
    const storageKey = `sentinel.wrapped.dismissed.${year}`;

    const [dismissed, setDismissed] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;
        try {
            return window.localStorage.getItem(storageKey) === "1";
        } catch {
            return false;
        }
    });

    if (!isDecember || dismissed) return null;

    const handleDismiss = () => {
        setDismissed(true);
        try {
            window.localStorage.setItem(storageKey, "1");
        } catch {
            // ignore storage errors
        }
    };

    return (
        <section
            aria-label={`${year} Home Wrapped spotlight`}
            className="relative overflow-hidden rounded-[22px] border border-[var(--accent)]/40 bg-[var(--bg-surface)]/92 px-4 py-3.5 shadow-[var(--shadow-md)] backdrop-blur-xl sm:px-5 sm:py-4"
        >
            {/* Theme-reactive ambient liquid glow */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-16 -right-12 h-48 w-64 rounded-full opacity-35 blur-3xl"
                style={{
                    background:
                        "radial-gradient(circle, var(--accent) 0%, var(--status-ok) 58%, transparent 100%)",
                }}
            />
            <div
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-16 -left-10 h-40 w-52 rounded-full opacity-20 blur-3xl"
                style={{
                    background: "radial-gradient(circle, var(--accent) 0%, transparent 72%)",
                }}
            />

            <div className="relative z-10 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-start gap-3 sm:items-center">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)] shadow-sm">
                        <Sparkles className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider uppercase text-[var(--accent)]">
                                December Edition · {year}
                            </span>
                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                100% Local Telemetry
                            </span>
                        </div>
                        <h2 className="mt-0.5 truncate text-[15px] font-bold tracking-tight text-[var(--text-primary)] sm:text-[16.5px]">
                            Your {year} {householdName ? `${householdName} ` : "Home "}Wrapped is ready
                        </h2>
                        <p className="mt-0.5 text-[12px] leading-snug text-[var(--text-secondary)]">
                            Explore your interactive 3D home pulse, busiest day, camera &amp; lighting
                            milestones, and save your shareable {year} poster.
                        </p>
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                    <button
                        type="button"
                        onClick={() => void navigate({ to: "/stats" })}
                        className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 px-3 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                        <BarChart3 className="h-3.5 w-3.5" />
                        <span className="hidden md:inline">Stats</span>
                    </button>
                    <button
                        type="button"
                        onClick={() =>
                            void navigate({
                                to: "/stats",
                                search: { wrapped: "1" },
                            })
                        }
                        className="sentinel-btn sentinel-btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 text-[12.5px] font-bold text-[var(--accent-fg)] shadow-sm active:scale-95"
                    >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Open Wrapped</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={handleDismiss}
                        title={`Dismiss ${year} Wrapped banner`}
                        aria-label={`Dismiss ${year} Wrapped banner`}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>
        </section>
    );
}
