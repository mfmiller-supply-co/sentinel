import { RefreshCw, Sparkles, WifiOff, X } from "lucide-react";
import { hapticTap } from "../pwa/nativeCapabilities";
import { applyPwaUpdate, dismissUpdateBanner, usePwa } from "../pwa/usePwa";
import { BootLoadingScreen } from "./StateScreens";

/**
 * Lightweight shell-level PWA status indicators kept separate from the full
 * PwaManager settings module so the entry bundle never pulls in push-alert editors.
 */
export function PwaUpdateOverlay() {
    const pwa = usePwa();
    const showUpdatePill = pwa.updateReady && !pwa.updateBannerDismissed && !pwa.isApplyingUpdate;

    return (
        <>
            {pwa.isUpdating && !pwa.isApplyingUpdate && (
                <div
                    role="status"
                    aria-label="Downloading Sentinel update in background"
                    className="pointer-events-none fixed inset-x-0 top-0 z-[95] h-[2.5px] overflow-hidden bg-transparent"
                >
                    <div className="sentinel-progress-bar h-full w-1/2 rounded-full bg-[var(--accent)] opacity-90" />
                </div>
            )}

            {showUpdatePill && (
                <div
                    role="status"
                    aria-live="polite"
                    data-update-pill="true"
                    className="fixed inset-x-4 bottom-[calc(4.85rem+env(safe-area-inset-bottom,0px))] z-[90] mx-auto flex max-w-[390px] items-center justify-between gap-2.5 rounded-2xl border border-[var(--accent)]/55 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-[var(--shadow-lg)] md:inset-x-auto md:right-5 md:bottom-5 md:mx-0 md:max-w-[420px]"
                >
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Sparkles className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                                <span className="truncate">Sentinel updated</span>
                                {pwa.availableBuildSha && (
                                    <span className="shrink-0 rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-secondary)]">
                                        {pwa.availableBuildSha}
                                    </span>
                                )}
                            </div>
                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                Tap Reload to pull the latest version
                            </div>
                        </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("medium");
                                applyPwaUpdate();
                            }}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-[12px] font-semibold text-[var(--accent-fg)] transition active:scale-95"
                        >
                            <RefreshCw className="h-3.5 w-3.5" />
                            <span>Reload</span>
                        </button>
                        <button
                            type="button"
                            aria-label="Dismiss update notice"
                            onClick={() => {
                                hapticTap("light");
                                dismissUpdateBanner();
                            }}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            )}

            {pwa.isApplyingUpdate && (
                <div className="sentinel-backdrop-in fixed inset-0 z-[100]">
                    <BootLoadingScreen status="Updating Sentinel…" />
                </div>
            )}
        </>
    );
}

export function PwaBanners({ hasDesktopRightRail = false }: { hasDesktopRightRail?: boolean }) {
    const pwa = usePwa();

    if (pwa.isOnline) {
        return null;
    }

    return (
        <div
            className={`shrink-0 px-4 pt-2 sm:px-6 ${
                hasDesktopRightRail ? "md:pr-[4.75rem] lg:pl-7 lg:pr-[5rem]" : "lg:px-8"
            }`}
        >
            <div
                role="status"
                className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-3.5 py-2 text-[13px] text-[var(--status-warn)]"
            >
                <span className="flex min-w-0 items-center gap-2 font-medium">
                    <WifiOff className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 break-words">
                        You&apos;re offline — check home Wi-Fi or Tailscale to reconnect.
                    </span>
                </span>
            </div>
        </div>
    );
}
