import { Popover } from "@base-ui/react/popover";
import { Link } from "@tanstack/react-router";
import {
    Bell,
    Download,
    Gift,
    Keyboard,
    LayoutGrid,
    Maximize2,
    Minimize2,
    Palette,
    QrCode,
    RefreshCw,
    Search,
    Sparkles,
    type LucideIcon,
} from "lucide-react";
import { Suspense, lazy, useState, type Dispatch, type SetStateAction } from "react";
import type { AuthSessionInfo } from "../../api/client";
import type { WsStatusSnapshot } from "../../api/wsClient";
import type { WeatherForecastData } from "../../hooks/useLocalWeather";
import type { ShortcutOverrides } from "../../hotkeys/registry";
import type { NavItem } from "../../navigation/registry";
import type { SkinHeaderStyle } from "../../skins/skins";
import type { WeatherLocationPref } from "../../store/uiStore";
import { DesktopAiFooterBar } from "../DesktopAiFooterBar";
import { UserAvatar } from "../UserAvatar";
import { StatusDot } from "../shellPrimitives";
import { NavMorePopoverPanel } from "./ShellHeaderAndPopovers";
import type { GroupedNavSection } from "./navConstants";

const DesktopAiChatWindow = lazy(() =>
    import("../DesktopAiChatDock").then((m) => ({ default: m.DesktopAiChatWindow })),
);

export interface ShellCommandRailAndDocksProps {
    session: AuthSessionInfo;
    pathname: string;
    kioskMode: boolean;
    showDesktopAiFooter: boolean;
    showSidebar: boolean;
    isRightSidebar: boolean;
    isAssistantRoute: boolean;
    desktopAiShortcutLabel: string;
    overrides: ShortcutOverrides;
    aiWindowOffsetClass: string;
    updateReady: boolean;
    isStandalone: boolean;
    onApplyUpdate: () => void;
    onInstallApp: () => void;
    showTopNavBar: boolean;
    headerStyle: SkinHeaderStyle;
    showDesktopDock: boolean;
    wsStatus: WsStatusSnapshot;
    wsTone: "ok" | "warn" | "err";
    clockText: string;
    weatherOpen: boolean;
    setWeatherOpen: Dispatch<SetStateAction<boolean>>;
    themeMenuOpen: boolean;
    setThemeMenuOpen: Dispatch<SetStateAction<boolean>>;
    weatherConfigured: boolean;
    weatherData: WeatherForecastData | undefined;
    weatherLoc: WeatherLocationPref;
    WeatherIcon: LucideIcon;
    canAccessAssistant: boolean;
    aiDockOpen: boolean;
    toggleAiDock: () => void;
    notificationsOpen: boolean;
    setNotificationsOpen: (open: boolean) => void;
    unreadNotifCount: number;
    setPaletteOpen: (open: boolean) => void;
    wrappedSeason: { isDecember: boolean; year: number };
    wrappedUnopened: boolean;
    onOpenWrapped: () => void;
    setGuestWifiOpen: (open: boolean) => void;
    activeThemeName: string;
    handleToggleKiosk: () => void;
    setShortcutsOpen: (open: boolean) => void;
    primaryItems: NavItem[];
    moreGroups: GroupedNavSection[];
    isItemActive: (item: NavItem) => boolean;
    setProfileOpen: (open: boolean) => void;
}

export function ShellCommandRailAndDocks({
    session,
    pathname,
    kioskMode,
    showDesktopAiFooter,
    showSidebar,
    isRightSidebar,
    isAssistantRoute,
    desktopAiShortcutLabel,
    overrides,
    aiWindowOffsetClass,
    updateReady,
    isStandalone,
    onApplyUpdate,
    onInstallApp,
    showTopNavBar,
    headerStyle,
    showDesktopDock,
    wsStatus,
    wsTone,
    clockText,
    weatherOpen,
    setWeatherOpen,
    themeMenuOpen,
    setThemeMenuOpen,
    weatherConfigured,
    weatherData,
    weatherLoc,
    WeatherIcon,
    canAccessAssistant,
    aiDockOpen,
    toggleAiDock,
    notificationsOpen,
    setNotificationsOpen,
    unreadNotifCount,
    setPaletteOpen,
    wrappedSeason,
    wrappedUnopened,
    onOpenWrapped,
    setGuestWifiOpen,
    activeThemeName,
    handleToggleKiosk,
    setShortcutsOpen,
    primaryItems,
    moreGroups,
    isItemActive,
    setProfileOpen,
}: ShellCommandRailAndDocksProps) {
    // Load the heavy AI chat window (rich cards, QR, streaming UI) only after the user first opens it,
    // then keep it mounted so active chat streams continue cleanly if minimized.
    const [aiWindowLoaded, setAiWindowLoaded] = useState(aiDockOpen);
    if (aiDockOpen && !aiWindowLoaded) {
        setAiWindowLoaded(true);
    }

    const [dockMoreOpen, setDockMoreOpen] = useState(false);
    const [lastPathname, setLastPathname] = useState(pathname);
    if (lastPathname !== pathname) {
        setLastPathname(pathname);
        if (dockMoreOpen) setDockMoreOpen(false);
    }

    const isDockMoreActive = moreGroups.some((group) => group.items.some((item) => isItemActive(item)));

    return (
        <>
            {/* Seamless 16px Concave Inner Corner connecting Sidebar to Fixed Desktop Footer
                without painting an opaque cover over Sentinel's glowing SVG background patterns */}
            {showDesktopAiFooter && showSidebar && (
                <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    className={`pointer-events-none absolute bottom-[38px] z-20 hidden md:block ${
                        isRightSidebar ? "right-0 -scale-x-100" : "left-0"
                    }`}
                >
                    <path
                        d="M0 0 L0 16 L16 16 A16 16 0 0 1 0 0 Z"
                        fill="var(--bg-surface)"
                        fillOpacity="0.92"
                    />
                    <path
                        d="M0.5 0 A15.5 15.5 0 0 0 16 15.5"
                        fill="none"
                        stroke="var(--border-subtle)"
                        strokeOpacity="0.8"
                        strokeWidth="1"
                    />
                </svg>
            )}

            {/* Linear-style Fixed Desktop AI Footer (connected seamlessly to sidebar via rounded inner radius) */}
            {showDesktopAiFooter && (
                <DesktopAiFooterBar
                    pathname={pathname}
                    shortcutLabel={desktopAiShortcutLabel}
                    overrides={overrides}
                    isAssistantRoute={isAssistantRoute}
                    connectedToSidebar={showSidebar}
                    isRightSidebar={isRightSidebar}
                    updateReady={updateReady}
                    onApplyUpdate={onApplyUpdate}
                />
            )}

            {/* Floating Persistent Desktop AI Chat Window (lazy-loaded on first open) */}
            {showDesktopAiFooter && aiWindowLoaded && (
                <Suspense fallback={null}>
                    <DesktopAiChatWindow pathname={pathname} sidebarOffsetClass={aiWindowOffsetClass} />
                </Suspense>
            )}

            {/* Floating Right-Gutter Liquid-Glass Command Rail (zero top vertical space lost!) */}
            {!showTopNavBar && headerStyle !== "minimal" && (
                <div className="pointer-events-none fixed top-4 right-3 z-30 hidden md:flex">
                    <div className="sentinel-glass-bar pointer-events-auto flex w-[50px] flex-col items-center gap-1 rounded-2xl px-1.5 py-2.5 shadow-[var(--shadow-md)]">
                        {/* Live Status + Compact Stacked Clock */}
                        <div
                            title={`Live sync: ${wsStatus.state}${wsStatus.lastPongMs !== null ? ` (${wsStatus.lastPongMs}ms)` : ""}`}
                            className="flex flex-col items-center gap-0.5 py-0.5 text-center"
                        >
                            <StatusDot tone={wsTone} />
                            <span className="mt-0.5 font-mono text-[11px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                                {clockText.split(" ")[0]}
                            </span>
                            {clockText.includes(" ") && (
                                <span className="font-mono text-[9px] font-semibold leading-none tracking-wider text-[var(--text-muted)]">
                                    {clockText.split(" ")[1]}
                                </span>
                            )}
                        </div>

                        <span className="my-0.5 h-px w-5 bg-[var(--border-subtle)]/80" aria-hidden="true" />

                        {/* Local Weather */}
                        <button
                            type="button"
                            onClick={() => {
                                setThemeMenuOpen(false);
                                setWeatherOpen((o) => !o);
                            }}
                            title={
                                weatherConfigured
                                    ? `Weather in ${weatherLoc.label} — click for forecast or change location`
                                    : "Click to set your home city for weather & sunrise/sunset"
                            }
                            aria-label="Local weather and forecast"
                            className={`flex w-full cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 transition-colors ${
                                weatherOpen
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            }`}
                        >
                            <WeatherIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="font-mono text-[10.5px] font-semibold leading-none tabular-nums">
                                {weatherConfigured && weatherData
                                    ? `${weatherData.current.temperature}°`
                                    : "City"}
                            </span>
                        </button>

                        <span className="my-0.5 h-px w-5 bg-[var(--border-subtle)]/80" aria-hidden="true" />

                        {/* Sentinel AI (⌘J) */}
                        {canAccessAssistant && (
                            <button
                                type="button"
                                onClick={toggleAiDock}
                                aria-label="Sentinel AI Assistant"
                                aria-pressed={aiDockOpen}
                                title="Sentinel AI (⌘J)"
                                className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors ${
                                    aiDockOpen || isAssistantRoute
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "bg-[var(--accent-soft)]/70 text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                                }`}
                            >
                                <Sparkles className="h-3.5 w-3.5" />
                            </button>
                        )}

                        {/* Notification Center */}
                        <button
                            type="button"
                            onClick={() => setNotificationsOpen(true)}
                            aria-label="Notification Center"
                            title={
                                unreadNotifCount > 0
                                    ? `Notifications (${unreadNotifCount} unread)`
                                    : "Notification Center"
                            }
                            className={`relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors ${
                                notificationsOpen
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Bell className="h-3.5 w-3.5" />
                            {unreadNotifCount > 0 && (
                                <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[9px] font-bold text-[var(--accent-fg)]">
                                    {unreadNotifCount > 9 ? "9+" : unreadNotifCount}
                                </span>
                            )}
                        </button>

                        {/* Search (⌘K) */}
                        <button
                            type="button"
                            onClick={() => setPaletteOpen(true)}
                            aria-label="Search Sentinel"
                            title="Search (⌘K)"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <Search className="h-3.5 w-3.5" />
                        </button>

                        {/* Seasonal December Home Wrapped Present Shortcut (glows until opened, normal after) */}
                        {wrappedSeason.isDecember && (
                            <button
                                type="button"
                                onClick={onOpenWrapped}
                                title={
                                    wrappedUnopened
                                        ? `Unwrap your ${wrappedSeason.year} Home Wrapped!`
                                        : `${wrappedSeason.year} Home Wrapped`
                                }
                                aria-label={`${wrappedSeason.year} Home Wrapped`}
                                className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-all ${
                                    wrappedUnopened
                                        ? "sentinel-gift-unopened hover:scale-105"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Gift className="h-3.5 w-3.5" />
                            </button>
                        )}

                        {/* Guest Wi-Fi QR */}
                        <button
                            type="button"
                            onClick={() => setGuestWifiOpen(true)}
                            title="Guest Wi-Fi QR Pass"
                            aria-label="Guest Wi-Fi QR Pass"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                        >
                            <QrCode className="h-3.5 w-3.5" />
                        </button>

                        {/* Theme / Skin Switcher */}
                        <button
                            type="button"
                            onClick={() => {
                                setWeatherOpen(false);
                                setThemeMenuOpen((o) => !o);
                            }}
                            title={`Theme: ${activeThemeName}`}
                            aria-label="Switch theme"
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors ${
                                themeMenuOpen
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                            }`}
                        >
                            <Palette className="h-3.5 w-3.5" />
                        </button>

                        {/* Subtle Update Ready Indicator */}
                        {updateReady && (
                            <button
                                type="button"
                                onClick={onApplyUpdate}
                                title="Sentinel update ready — click to reload"
                                aria-label="Apply Sentinel update"
                                className="relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                            >
                                <RefreshCw className="h-3.5 w-3.5" />
                                <span className="absolute top-1 right-1 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                            </button>
                        )}

                        {/* Install PWA */}
                        {!isStandalone && (
                            <button
                                type="button"
                                onClick={onInstallApp}
                                title="Install Sentinel App"
                                aria-label="Install Sentinel App"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                            >
                                <Download className="h-3.5 w-3.5" />
                            </button>
                        )}

                        {/* Wall Mode */}
                        <button
                            type="button"
                            onClick={handleToggleKiosk}
                            title={kioskMode ? "Exit Wall Mode" : "Wall Mode"}
                            aria-label={kioskMode ? "Exit Wall Mode" : "Enter Wall Mode"}
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors ${
                                kioskMode
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {kioskMode ? (
                                <Minimize2 className="h-3.5 w-3.5" />
                            ) : (
                                <Maximize2 className="h-3.5 w-3.5" />
                            )}
                        </button>

                        {/* Keyboard Shortcuts */}
                        {!kioskMode && (
                            <button
                                type="button"
                                onClick={() => setShortcutsOpen(true)}
                                title="Keyboard Shortcuts (?)"
                                aria-label="Keyboard shortcuts"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <Keyboard className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Desktop Floating Bottom Dock (for `dock-bottom` & Winamp `compact-strip` skins) */}
            {showDesktopDock && !kioskMode && (
                <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 hidden justify-center px-4 md:flex">
                    <nav
                        data-skin-slot="dock"
                        aria-label="Desktop skin dock"
                        className="sentinel-glass-bar pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl px-2.5 py-1.5 shadow-[var(--shadow-md)]"
                    >
                        {primaryItems.map((item) => {
                            const Icon = item.icon;
                            const active = isItemActive(item);
                            return (
                                <Link
                                    key={item.id}
                                    to={item.path}
                                    activeOptions={{ exact: item.path === "/" }}
                                    aria-current={active ? "page" : undefined}
                                    title={item.label}
                                    className={`group flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 text-[11px] font-medium transition-all duration-150 hover:-translate-y-0.5 ${
                                        active
                                            ? "sentinel-nav-pill-active font-semibold"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon className="h-4.5 w-4.5 shrink-0" />
                                    <span className="max-w-[58px] truncate leading-none">
                                        {item.shortLabel}
                                    </span>
                                </Link>
                            );
                        })}
                        {moreGroups.length > 0 && (
                            <Popover.Root
                                open={dockMoreOpen}
                                onOpenChange={(next) => {
                                    if (next) {
                                        setWeatherOpen(false);
                                        setThemeMenuOpen(false);
                                    }
                                    setDockMoreOpen(next);
                                }}
                            >
                                <Popover.Trigger
                                    aria-label="More pages"
                                    title="More pages"
                                    className={`group flex cursor-pointer flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 text-[11px] font-medium transition-all duration-150 hover:-translate-y-0.5 ${
                                        dockMoreOpen || isDockMoreActive
                                            ? "sentinel-nav-pill-active font-semibold"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <LayoutGrid className="h-4.5 w-4.5 shrink-0" />
                                    <span className="leading-none">More</span>
                                </Popover.Trigger>
                                <Popover.Portal>
                                    <Popover.Positioner
                                        side="top"
                                        align="center"
                                        sideOffset={10}
                                        className="z-[86]"
                                    >
                                        <Popover.Popup className="sentinel-modal-in sentinel-elevated-panel max-h-[min(70dvh,540px)] w-[min(380px,calc(100vw-24px))] overflow-y-auto rounded-2xl p-3">
                                            <NavMorePopoverPanel
                                                moreGroups={moreGroups}
                                                isItemActive={isItemActive}
                                                onClose={() => setDockMoreOpen(false)}
                                            />
                                        </Popover.Popup>
                                    </Popover.Positioner>
                                </Popover.Portal>
                            </Popover.Root>
                        )}
                        <span className="mx-1 h-7 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
                        <button
                            type="button"
                            onClick={() => {
                                setDockMoreOpen(false);
                                setPaletteOpen(true);
                            }}
                            title="Search (⌘K)"
                            className="flex flex-col items-center gap-0.5 rounded-xl px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] transition hover:-translate-y-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <Search className="h-4.5 w-4.5" />
                            <span className="leading-none">Search</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setDockMoreOpen(false);
                                setWeatherOpen(false);
                                setThemeMenuOpen((o) => !o);
                            }}
                            title="Switch Skin & Theme"
                            className="flex flex-col items-center gap-0.5 rounded-xl px-2.5 py-1.5 text-[11px] text-[var(--accent)] transition hover:-translate-y-0.5 hover:bg-[var(--bg-hover)]"
                        >
                            <Palette className="h-4.5 w-4.5" />
                            <span className="leading-none">Skins</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setProfileOpen(true)}
                            title={session.display_name || session.username}
                            className="ml-0.5 flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full hover:ring-2 hover:ring-[var(--accent)]/60"
                        >
                            <UserAvatar
                                username={session.username}
                                displayName={session.display_name}
                                avatarUrl={session.avatar_data_url}
                                size="sm"
                            />
                        </button>
                    </nav>
                </div>
            )}
        </>
    );
}
