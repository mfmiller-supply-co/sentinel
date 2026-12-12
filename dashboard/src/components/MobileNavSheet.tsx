import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
    BarChart3,
    Box,
    CloudSun,
    Compass,
    Home,
    LayoutGrid,
    Lightbulb,
    Network,
    Plug,
    Radio,
    Rss,
    Shield,
    Sparkles,
    Thermometer,
    Video,
    Workflow,
    type LucideIcon,
} from "lucide-react";
import type { AuthSessionInfo } from "../api/typesCore";
import { useSession } from "../auth/useSession";
import { useSwipeUpToOpen } from "../hooks/useSwipeToDismiss";
import type { NavItem } from "../navigation/registry";
import { ALL_DOCK_CANDIDATES, useMobilePrefs } from "../pwa/mobilePreferences";
import { hapticTap } from "../pwa/nativeCapabilities";
import { HapticTapButton } from "./shellPrimitives";

const MobileNavDrawers = lazy(() =>
    import("./MobileNavDrawers").then((m) => ({ default: m.MobileNavDrawers })),
);

const DOCK_ICON_MAP: Record<string, LucideIcon> = {
    "/": Compass,
    "/house/twin": Box,
    "/security": Video,
    "/assistant": Sparkles,
    "/lights": Lightbulb,
    "/climate": Thermometer,
    "/weather": CloudSun,
    "/radar": Radio,
    "/appliances": Plug,
    "/trust": Shield,
    "/automations": Workflow,
    "/reader": Rss,
    "/house": Home,
    "/network": Network,
    "/stats": BarChart3,
};

const SHEET_PATHS = [
    "/house/twin",
    "/assistant",
    "/climate",
    "/weather",
    "/radar",
    "/trust",
    "/appliances",
    "/reader",
    "/stats",
    "/automations",
    "/house",
    "/network",
    "/homekit",
    "/system",
    "/themes",
] as const;

export function MobileNavSheet({
    pathname,
    open,
    onOpenChange,
    keyboardOpen = false,
    onScrollToTop,
    session,
    secondaryItems,
    showInstallButton,
    onOpenSearch,
    onOpenGuestWifi,
    onToggleWallView,
    onInstallApp,
    onOpenProfile,
    onLogout,
}: {
    pathname: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    keyboardOpen?: boolean;
    onScrollToTop?: () => void;
    session: AuthSessionInfo;
    secondaryItems: NavItem[];
    showInstallButton: boolean;
    onOpenSearch: () => void;
    onOpenGuestWifi: () => void;
    onToggleWallView: () => void;
    onInstallApp: () => void;
    onOpenProfile: () => void;
    onLogout: () => void;
}) {
    const navigate = useNavigate();
    const mobilePrefs = useMobilePrefs();
    const [quickMenuPath, setQuickMenuPath] = useState<string | null>(null);
    const [lastPathname, setLastPathname] = useState(pathname);
    if (lastPathname !== pathname) {
        setLastPathname(pathname);
        if (quickMenuPath !== null) setQuickMenuPath(null);
    }

    const suppressClickRef = useRef(false);
    const longPressTimerRef = useRef<number | null>(null);
    const pressOriginRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

    const { canAccessPath } = useSession();
    const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname || "/";

    const visibleDockTabs = useMemo(() => {
        const mapped: Array<{
            path: string;
            label: string;
            exact: boolean;
            icon: LucideIcon;
        }> = [];
        for (const path of mobilePrefs.dockPaths) {
            const meta = ALL_DOCK_CANDIDATES.find((c) => c.path === path);
            if (!meta || !canAccessPath(meta.path)) continue;
            mapped.push({
                path: meta.path,
                label: meta.label,
                exact: meta.exact,
                icon: DOCK_ICON_MAP[meta.path] ?? Compass,
            });
        }
        if (mapped.length > 0) return mapped;
        return [
            { path: "/", label: "Home", exact: true, icon: Compass },
            { path: "/house/twin", label: "3D House", exact: false, icon: Box },
            { path: "/security", label: "Cameras", exact: false, icon: Video },
            { path: "/lights", label: "Lights", exact: false, icon: Lightbulb },
        ].filter((t) => canAccessPath(t.path));
    }, [mobilePrefs.dockPaths, canAccessPath]);

    const pinnedPaths = useMemo(() => visibleDockTabs.map((t) => t.path), [visibleDockTabs]);

    const visibleSheetPaths = useMemo(() => {
        const pinnedSet = new Set(pinnedPaths);
        return SHEET_PATHS.filter((path) => canAccessPath(path) && !pinnedSet.has(path));
    }, [canAccessPath, pinnedPaths]);

    const clearLongPress = useCallback(() => {
        if (longPressTimerRef.current !== null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        pressOriginRef.current = null;
    }, []);

    const handleSwipeUpOpen = useCallback(() => {
        clearLongPress();
        hapticTap("light");
        onOpenChange(true);
    }, [clearLongPress, onOpenChange]);

    const dockSwipe = useSwipeUpToOpen({
        onOpen: handleSwipeUpOpen,
        enabled: !open && quickMenuPath === null && !keyboardOpen,
        thresholdPx: 26,
    });

    useEffect(() => {
        const onVisibility = () => {
            if (document.visibilityState !== "visible") {
                clearLongPress();
            }
        };
        window.addEventListener("blur", clearLongPress);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("blur", clearLongPress);
            document.removeEventListener("visibilitychange", onVisibility);
            clearLongPress();
        };
    }, [clearLongPress]);

    const isPathActive = (path: string, exact = false) => {
        if (exact) return normalizedPath === path;
        if (
            path === "/house" &&
            (normalizedPath === "/house/twin" || normalizedPath.startsWith("/house/twin/"))
        ) {
            return false;
        }
        return normalizedPath === path || normalizedPath.startsWith(`${path}/`);
    };

    const isMoreActive =
        visibleSheetPaths.some((path) => isPathActive(path)) ||
        secondaryItems.some((item) => isPathActive(item.path));

    const slotCount = visibleDockTabs.length + 1;

    const startTabLongPress = (tabPath: string, e: React.PointerEvent<HTMLElement>) => {
        if (e.pointerType !== "touch") return;
        clearLongPress();
        pressOriginRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
        longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            pressOriginRef.current = null;
            suppressClickRef.current = true;
            window.setTimeout(() => {
                suppressClickRef.current = false;
            }, 260);
            hapticTap("medium");
            setQuickMenuPath(tabPath);
        }, 430);
    };

    const handleTabPointerMove = (e: React.PointerEvent<HTMLElement>) => {
        const origin = pressOriginRef.current;
        if (!origin || origin.pointerId !== e.pointerId) return;
        if (Math.abs(e.clientX - origin.x) > 8 || Math.abs(e.clientY - origin.y) > 8) {
            clearLongPress();
        }
    };

    return (
        <>
            {/* Machined Floating Smoked-Glass Mobile Bottom Navigation (M.F. Miller Supply Co. architecture) */}
            <nav
                aria-label="Mobile bottom navigation"
                aria-hidden={keyboardOpen ? true : undefined}
                data-testid="mobile-bottom-nav"
                className={`pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pt-1 pb-[max(0.6rem,env(safe-area-inset-bottom,0px))] transition-all duration-200 md:hidden ${
                    keyboardOpen ? "translate-y-28 opacity-0" : "translate-y-0 opacity-100"
                }`}
            >
                <div
                    ref={dockSwipe.dockRef}
                    onContextMenu={(e) => e.preventDefault()}
                    style={{
                        gridTemplateColumns: `repeat(${slotCount}, minmax(0, 1fr))`,
                    }}
                    className={`sentinel-mobile-dock grid select-none rounded-2xl p-1 ${
                        keyboardOpen ? "pointer-events-none" : "pointer-events-auto"
                    }`}
                >
                    {visibleDockTabs.map((tab) => {
                        const Icon = tab.icon;
                        const active = !open && isPathActive(tab.path, tab.exact);
                        return (
                            <HapticTapButton
                                key={tab.path}
                                ariaLabel={tab.label}
                                ariaCurrent={active ? "page" : undefined}
                                onPointerDown={(e) => startTabLongPress(tab.path, e)}
                                onPointerMove={handleTabPointerMove}
                                onPointerUp={clearLongPress}
                                onPointerCancel={clearLongPress}
                                onClick={() => {
                                    if (suppressClickRef.current) {
                                        suppressClickRef.current = false;
                                        return;
                                    }
                                    clearLongPress();
                                    if (open) onOpenChange(false);
                                    if (active && normalizedPath === tab.path) {
                                        onScrollToTop?.();
                                    } else {
                                        void navigate({ to: tab.path });
                                    }
                                }}
                                className={`relative flex min-h-[56px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[11.5px] font-medium transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.94] ${
                                    active
                                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent)_28%,transparent)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon className="h-[20px] w-[20px] shrink-0" aria-hidden="true" />
                                <span className="max-w-full truncate leading-none">{tab.label}</span>
                            </HapticTapButton>
                        );
                    })}

                    <HapticTapButton
                        onClick={() => {
                            clearLongPress();
                            onOpenChange(!open);
                        }}
                        ariaLabel="More"
                        ariaExpanded={open}
                        ariaHaspopup="dialog"
                        dataTestId="mobile-more-nav-btn"
                        className={`relative flex min-h-[56px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[11.5px] font-medium transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.94] ${
                            isMoreActive || open
                                ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent)_28%,transparent)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <LayoutGrid
                            className={`h-[20px] w-[20px] shrink-0 transition-transform duration-200 ${
                                open ? "rotate-90 scale-90" : ""
                            }`}
                            aria-hidden="true"
                        />
                        <span className="max-w-full truncate leading-none">More</span>
                    </HapticTapButton>
                </div>
            </nav>

            {(open || quickMenuPath !== null) && (
                <Suspense fallback={null}>
                    <MobileNavDrawers
                        pathname={pathname}
                        open={open}
                        onOpenChange={onOpenChange}
                        quickMenuPath={quickMenuPath}
                        onQuickMenuPathChange={setQuickMenuPath}
                        pinnedPaths={pinnedPaths}
                        session={session}
                        secondaryItems={secondaryItems}
                        showInstallButton={showInstallButton}
                        onOpenSearch={onOpenSearch}
                        onOpenGuestWifi={onOpenGuestWifi}
                        onToggleWallView={onToggleWallView}
                        onInstallApp={onInstallApp}
                        onOpenProfile={onOpenProfile}
                        onLogout={onLogout}
                    />
                </Suspense>
            )}
        </>
    );
}
