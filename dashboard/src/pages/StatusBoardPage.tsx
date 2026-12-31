import { useQuery } from "@tanstack/react-query";
import { Lock, ShieldCheck } from "lucide-react";
import { uptimeApi } from "../api/uptimeApi";
import { UptimeBoardPanel } from "../components/UptimeBoardPanel";
import { Button } from "../components/ui";

/**
 * Standalone Household Status Board (`/status`).
 * Zero login required on Home Wi-Fi (LAN) & Tailscale, exposing zero internal IPs or hostnames.
 * Externally (Cloudflare Tunnel), `/api/v1/uptime/public-status` enforces Passkey authentication.
 */
export function StatusBoardPage() {
    const query = useQuery({
        queryKey: ["uptime-public-status"],
        queryFn: uptimeApi.getPublicStatus,
        refetchInterval: 30_000,
        retry: false,
    });

    const isUnauthorized = query.data?.status === 401 || query.data?.status === 403;

    return (
        <div
            className="h-full w-full overflow-y-auto overscroll-y-contain bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            style={{ WebkitOverflowScrolling: "touch" }}
        >
            <div className="ios-pwa-top-plate md:hidden" aria-hidden="true" />
            <div className="safe-pt-header mx-auto w-full max-w-5xl space-y-5 px-4 pb-[max(2.5rem,env(safe-area-inset-bottom,2.5rem))] sm:px-6 sm:py-8">
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)]/80 pt-3 pb-4 sm:pt-0">
                    <div className="flex items-center gap-2.5">
                        <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]">
                            <ShieldCheck className="h-5 w-5" />
                        </span>
                        <div>
                            <h1 className="text-[18px] font-bold tracking-tight text-[var(--text-primary)]">
                                Household Status Board
                            </h1>
                            <p className="text-[12px] text-[var(--text-muted)]">
                                Live home network, storage, media, and infrastructure health
                            </p>
                        </div>
                    </div>
                    <a
                        href="/"
                        className="inline-flex h-8 items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                    >
                        Open Sentinel →
                    </a>
                </header>

                {query.isLoading ? (
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        {[0, 1].map((i) => (
                            <div key={i} className="sentinel-surface-card space-y-3 rounded-2xl p-5">
                                <div className="sentinel-shimmer h-4 w-32 rounded" />
                                <div className="sentinel-shimmer h-14 w-full rounded-xl" />
                                <div className="sentinel-shimmer h-14 w-full rounded-xl" />
                            </div>
                        ))}
                    </div>
                ) : isUnauthorized ? (
                    <div className="mx-auto max-w-md space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center">
                        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Lock className="h-5 w-5" />
                        </span>
                        <div className="space-y-1">
                            <h2 className="text-[16px] font-bold text-[var(--text-primary)]">
                                Sign in required outside Home Wi-Fi
                            </h2>
                            <p className="text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                                The Household Status Board is open automatically on home Wi-Fi and Tailscale.
                                Sign in with your Sentinel Passkey to view it remotely.
                            </p>
                        </div>
                        <Button
                            variant="primary"
                            onClick={() => {
                                window.location.assign("/");
                            }}
                        >
                            Sign In to Sentinel
                        </Button>
                    </div>
                ) : (
                    <UptimeBoardPanel
                        editable={false}
                        publicData={query.data?.data ?? null}
                        onRefreshPublic={() => void query.refetch()}
                        isRefreshingPublic={query.isFetching}
                    />
                )}
            </div>
        </div>
    );
}
