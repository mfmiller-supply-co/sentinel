import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, BarChart3, Gift, X } from "lucide-react";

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
            className="sentinel-surface-card relative overflow-hidden rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-xs sm:px-4"
        >
            <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-10 -right-8 h-28 w-44 rounded-full opacity-25 blur-2xl"
                style={{
                    background:
                        "radial-gradient(circle, var(--accent) 0%, var(--status-ok) 60%, transparent 100%)",
                }}
            />

            <div className="relative z-10 flex items-center justify-between gap-2.5">
                <button
                    type="button"
                    onClick={() =>
                        void navigate({
                            to: "/stats",
                            search: { wrapped: "1" },
                        })
                    }
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                >
                    <div className="sentinel-gift-unopened flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--accent)]/40">
                        <Gift className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                        <div className="text-[12.5px] leading-snug font-bold tracking-tight text-[var(--text-primary)] sm:truncate sm:text-[13.5px]">
                            {year} {householdName ? `${householdName} ` : "Home "}Wrapped is ready
                        </div>
                        <p className="hidden truncate text-[11.5px] text-[var(--text-muted)] sm:block">
                            Daily rhythm, camera highlights &amp; shareable {year} poster
                        </p>
                    </div>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => void navigate({ to: "/stats" })}
                        className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95 sm:inline-flex"
                    >
                        <BarChart3 className="h-3.5 w-3.5" />
                        <span>Stats</span>
                    </button>
                    <button
                        type="button"
                        onClick={() =>
                            void navigate({
                                to: "/stats",
                                search: { wrapped: "1" },
                            })
                        }
                        className="sentinel-btn sentinel-btn-primary inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-3 text-[11.5px] font-bold text-[var(--accent-fg)] shadow-xs active:scale-95"
                    >
                        <span>Unwrap</span>
                        <ArrowRight className="h-3 w-3" />
                    </button>
                    <button
                        type="button"
                        onClick={handleDismiss}
                        title={`Dismiss ${year} Wrapped banner`}
                        aria-label={`Dismiss ${year} Wrapped banner`}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                </div>
            </div>
        </section>
    );
}
