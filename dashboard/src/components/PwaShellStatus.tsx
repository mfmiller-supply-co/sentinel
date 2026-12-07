import { WifiOff } from "lucide-react";
import { usePwa } from "../pwa/usePwa";
import { BootLoadingScreen } from "./StateScreens";

/**
 * Lightweight shell-level PWA status indicators kept separate from the full
 * PwaManager settings module so the entry bundle never pulls in push-alert editors.
 */
export function PwaUpdateOverlay() {
    const pwa = usePwa();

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
