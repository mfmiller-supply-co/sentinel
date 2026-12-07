import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
    BarChart3,
    Box,
    CloudSun,
    Compass,
    Home,
    Lightbulb,
    Menu,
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
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [lastPathname, setLastPathname] = useState(pathname);
    if (lastPathname !== pathname) {
        setLastPathname(pathname);
        if (dragIndex !== null) setDragIndex(null);
        if (quickMenuPath !== null) setQuickMenuPath(null);
    }
    const dockRef = useRef<HTMLDivElement>(null);
    const suppressClickRef = useRef(false);
    const longPressTimerRef = useRef<number | null>(null);
    const touchDragRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        dragged: boolean;
        longPressed: boolean;
        lastSlot: number;
    } | null>(null);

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

    const clearLongPressTimer = useCallback(() => {
        if (longPressTimerRef.current !== null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    }, []);

    const resetTransientDrag = useCallback(() => {
        clearLongPressTimer();
        touchDragRef.current = null;
        setDragIndex(null);
    }, [clearLongPressTimer]);

    useEffect(() => {
        const onReset = () => resetTransientDrag();
        const onVisibility = () => {
            if (document.visibilityState !== "visible") {
                resetTransientDrag();
            }
        };
        window.addEventListener("blur", onReset);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("blur", onReset);
            document.removeEventListener("visibilitychange", onVisibility);
            clearLongPressTimer();
        };
    }, [clearLongPressTimer, resetTransientDrag]);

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
    const moreSlotIndex = visibleDockTabs.length;
    const matchedTabIndex = visibleDockTabs.findIndex((tab) => isPathActive(tab.path, tab.exact));
    const activeSlotIndex =
        open || isMoreActive
            ? moreSlotIndex
            : matchedTabIndex >= 0
              ? matchedTabIndex
              : normalizedPath === "/"
                ? 0
                : moreSlotIndex;

    const isDragging = dragIndex !== null;
    const displayFloatIndex = dragIndex ?? activeSlotIndex;
    const highlightedSlotIndex =
        dragIndex !== null ? Math.min(slotCount - 1, Math.max(0, Math.round(dragIndex))) : activeSlotIndex;

    const computeRubberBandSlot = (clientX: number): number => {
        const rect = dockRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 8) return activeSlotIndex;
        const innerLeft = rect.left + 4;
        const innerWidth = rect.width - 8;
        const slotWidth = innerWidth / slotCount;
        const raw = (clientX - innerLeft) / slotWidth - 0.5;
        if (raw < 0) return raw * 0.22;
        if (raw > slotCount - 1) return slotCount - 1 + (raw - (slotCount - 1)) * 0.22;
        return raw;
    };

    const handleDockPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType !== "touch") return;
        clearLongPressTimer();
        const initialSlot = Math.min(
            slotCount - 1,
            Math.max(0, Math.round(computeRubberBandSlot(e.clientX))),
        );
        touchDragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            dragged: false,
            longPressed: false,
            lastSlot: initialSlot,
        };
        // Long-press any pinned tab (430ms) opens contextual Quick Actions sheet
        const pressedTab = visibleDockTabs[initialSlot];
        if (pressedTab) {
            longPressTimerRef.current = window.setTimeout(() => {
                const drag = touchDragRef.current;
                if (!drag || drag.dragged) return;
                drag.longPressed = true;
                suppressClickRef.current = true;
                window.setTimeout(() => {
                    suppressClickRef.current = false;
                }, 260);
                hapticTap("medium");
                setQuickMenuPath(pressedTab.path);
            }, 430);
        }
    };

    const handleDockPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = touchDragRef.current;
        if (!drag || drag.longPressed || e.pointerId !== drag.pointerId) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
            clearLongPressTimer();
        }
        if (!drag.dragged) {
            if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
                touchDragRef.current = null;
                return;
            }
            if (Math.abs(dx) < 7) return;
            drag.dragged = true;
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore if capture is unavailable
            }
            hapticTap("light");
        }
        const nextFloat = computeRubberBandSlot(e.clientX);
        setDragIndex(nextFloat);
        const snapped = Math.min(slotCount - 1, Math.max(0, Math.round(nextFloat)));
        if (snapped !== drag.lastSlot) {
            drag.lastSlot = snapped;
            hapticTap("light");
        }
    };

    const finishDockDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
        clearLongPressTimer();
        const drag = touchDragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        const wasDragged = drag.dragged;
        const wasLongPressed = drag.longPressed;
        const targetSlot = drag.lastSlot;
        touchDragRef.current = null;
        setDragIndex(null);

        if (wasLongPressed || !wasDragged || cancelled) return;

        suppressClickRef.current = true;
        window.setTimeout(() => {
            suppressClickRef.current = false;
        }, 90);

        if (targetSlot === moreSlotIndex) {
            onOpenChange(true);
            return;
        }
        const targetTab = visibleDockTabs[targetSlot];
        if (targetTab) {
            if (open) onOpenChange(false);
            if (!isPathActive(targetTab.path, targetTab.exact)) {
                void navigate({ to: targetTab.path });
            } else {
                onScrollToTop?.();
            }
        }
    };

    // Subtle optical glass-edge magnification & refraction shift for each tab as the lens passes over it
    const getOpticalSlotStyle = (slotIdx: number): CSSProperties | undefined => {
        if (!isDragging) return undefined;
        const delta = slotIdx - displayFloatIndex;
        const absDelta = Math.abs(delta);
        if (absDelta >= 0.9) return undefined;
        const centerProximity = Math.max(0, 1 - absDelta / 0.62);
        const edgeBand = Math.sin(Math.min(1, absDelta / 0.85) * Math.PI);
        const scale = 1 + centerProximity * 0.12;
        const shiftX = Math.sign(delta) * edgeBand * 3.2;
        return {
            transform: `translate3d(${shiftX.toFixed(2)}px, 0, 0) scale(${scale.toFixed(3)})`,
            transition: "none",
        };
    };

    return (
        <>
            {/* Floating Clear Refractive Liquid Glass Mobile Bottom Dock */}
            <nav
                aria-label="Mobile navigation"
                aria-hidden={keyboardOpen ? true : undefined}
                className={`pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pt-1 pb-[max(0.6rem,calc(env(safe-area-inset-bottom,0px)-6px))] transition-all duration-200 md:hidden ${
                    keyboardOpen ? "translate-y-28 opacity-0" : "translate-y-0 opacity-100"
                }`}
            >
                <div
                    ref={dockRef}
                    onPointerDown={handleDockPointerDown}
                    onPointerMove={handleDockPointerMove}
                    onPointerUp={(e) => finishDockDrag(e, false)}
                    onPointerCancel={(e) => finishDockDrag(e, true)}
                    onLostPointerCapture={() => resetTransientDrag()}
                    onContextMenu={(e) => e.preventDefault()}
                    onClickCapture={(e) => {
                        if (suppressClickRef.current) {
                            e.preventDefault();
                            e.stopPropagation();
                            suppressClickRef.current = false;
                        }
                    }}
                    onChangeCapture={(e) => {
                        if (suppressClickRef.current) {
                            e.preventDefault();
                            e.stopPropagation();
                        }
                    }}
                    style={{
                        gridTemplateColumns: `repeat(${slotCount}, minmax(0, 1fr))`,
                        touchAction: "pan-y",
                    }}
                    className={`sentinel-liquid-dock grid select-none rounded-full p-1 ${
                        keyboardOpen ? "pointer-events-none" : "pointer-events-auto"
                    }`}
                >
                    {/* Under-layer resting neutral glass pillow */}
                    <div
                        aria-hidden="true"
                        data-dragging={isDragging ? "true" : "false"}
                        style={{
                            width: `calc((100% - 8px) / ${slotCount})`,
                            transform: `translate3d(${displayFloatIndex * 100}%, 0, 0)`,
                        }}
                        className="sentinel-liquid-thumb-track z-0"
                    >
                        <div className="sentinel-liquid-thumb-lens" />
                    </div>

                    {visibleDockTabs.map((tab, idx) => {
                        const Icon = tab.icon;
                        const active = isPathActive(tab.path, tab.exact);
                        const highlighted = highlightedSlotIndex === idx;
                        return (
                            <HapticTapButton
                                key={tab.path}
                                ariaLabel={tab.label}
                                ariaCurrent={active ? "page" : undefined}
                                onClick={() => {
                                    if (suppressClickRef.current) {
                                        suppressClickRef.current = false;
                                        return;
                                    }
                                    resetTransientDrag();
                                    if (open) onOpenChange(false);
                                    if (active && normalizedPath === tab.path) {
                                        onScrollToTop?.();
                                    } else {
                                        void navigate({ to: tab.path });
                                    }
                                }}
                                style={getOpticalSlotStyle(idx)}
                                className={`relative z-10 flex min-h-[52px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-full px-1 py-1.5 text-[11px] transition-all duration-200 ${
                                    highlighted
                                        ? "font-semibold text-[var(--text-primary)]"
                                        : "font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                } ${!isDragging ? "active:scale-[0.93]" : ""}`}
                            >
                                <Icon
                                    className={`h-[20px] w-[20px] transition-colors duration-200 ${
                                        highlighted ? "text-[var(--accent)]" : ""
                                    }`}
                                    aria-hidden="true"
                                />
                                <span className="truncate leading-none">{tab.label}</span>
                            </HapticTapButton>
                        );
                    })}

                    <HapticTapButton
                        onClick={() => {
                            if (suppressClickRef.current) {
                                suppressClickRef.current = false;
                                return;
                            }
                            resetTransientDrag();
                            onOpenChange(!open);
                        }}
                        ariaLabel="More"
                        ariaExpanded={open}
                        ariaHaspopup="dialog"
                        style={getOpticalSlotStyle(moreSlotIndex)}
                        className={`relative z-10 flex min-h-[52px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-full px-1 py-1.5 text-[11px] transition-all duration-200 ${
                            highlightedSlotIndex === moreSlotIndex
                                ? "font-semibold text-[var(--text-primary)]"
                                : "font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        } ${!isDragging ? "active:scale-[0.93]" : ""}`}
                    >
                        <Menu
                            className={`h-[20px] w-[20px] transition-transform duration-200 ${
                                open
                                    ? "rotate-90 scale-90 text-[var(--accent)]"
                                    : highlightedSlotIndex === moreSlotIndex
                                      ? "text-[var(--accent)]"
                                      : ""
                            }`}
                            aria-hidden="true"
                        />
                        <span className="truncate leading-none">More</span>
                    </HapticTapButton>

                    {/* Foreground clear refractive glass lens cap passing OVER icons & text while touch-dragging */}
                    <div
                        aria-hidden="true"
                        data-dragging={isDragging ? "true" : "false"}
                        style={{
                            width: `calc((100% - 8px) / ${slotCount})`,
                            transform: `translate3d(${displayFloatIndex * 100}%, 0, 0)`,
                        }}
                        className="sentinel-liquid-thumb-track z-20"
                    >
                        <div className="sentinel-liquid-lens-cap" />
                    </div>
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
