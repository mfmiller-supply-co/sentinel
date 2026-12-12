import { Popover } from "@base-ui/react/popover";
import { Link } from "@tanstack/react-router";
import {
    Bell,
    Check,
    ChevronDown,
    ChevronLeft,
    LayoutGrid,
    Palette,
    Pencil,
    RefreshCw,
    Search,
    type LucideIcon,
} from "lucide-react";
import { Suspense, lazy, useState, type Dispatch, type SetStateAction } from "react";
import type { AuthSessionInfo } from "../../api/client";
import type { WsStatusSnapshot } from "../../api/wsClient";
import type { EdgeSwipeBackState } from "../../hooks/useEdgeSwipeBack";
import type { WeatherForecastData } from "../../hooks/useLocalWeather";
import type { PullToRefreshState } from "../../hooks/usePullToRefresh";
import { formatShortcutParts, resolveShortcutKey, type ShortcutOverrides } from "../../hotkeys/registry";
import type { NavItem } from "../../navigation/registry";
import type { SentinelSkinDefinition, SkinHeaderStyle } from "../../skins/skins";
import type { WeatherLocationPref } from "../../store/uiStore";
import type { AppearanceConfig, ThemeDefinition } from "../../theme/themes";
import { SentinelLogo } from "../SentinelLogo";
import { UserAvatar } from "../UserAvatar";
import { KbdChord } from "../shellPrimitives";
import type { GroupedNavSection } from "./navConstants";

const WeatherPillPopover = lazy(() =>
    import("../WeatherPillPopover").then((m) => ({ default: m.WeatherPillPopover })),
);

export interface ShellHeaderAndPopoversProps {
    session: AuthSessionInfo;
    householdName: string;
    pathname: string;
    kioskMode: boolean;
    showLcdMarquee: boolean;
    showTopNavBar: boolean;
    headerStyle: SkinHeaderStyle;
    showDesktopAiFooter: boolean;
    activeSkin: SentinelSkinDefinition;
    allSkins: SentinelSkinDefinition[];
    activeTheme: ThemeDefinition;
    allThemes: ThemeDefinition[];
    appearance: AppearanceConfig;
    selectSkin: (skinId: string, useSkinPalette?: boolean) => void;
    selectTheme: (themeId: string) => void;
    currentNav: NavItem | null;
    primaryItems: NavItem[];
    moreGroups: GroupedNavSection[];
    isItemActive: (item: NavItem) => boolean;
    aiDockOpen: boolean;
    toggleAiDock: () => void;
    wsStatus: WsStatusSnapshot;
    showWsBanner: boolean;
    onReconnectWs: () => void;
    clockText: string;
    weatherConfigured: boolean;
    weatherData: WeatherForecastData | undefined;
    weatherLoc: WeatherLocationPref;
    WeatherIcon: LucideIcon;
    weatherOpen: boolean;
    setWeatherOpen: Dispatch<SetStateAction<boolean>>;
    themeMenuOpen: boolean;
    setThemeMenuOpen: Dispatch<SetStateAction<boolean>>;
    updateReady: boolean;
    onApplyUpdate: () => void;
    overrides: ShortcutOverrides;
    unreadNotifCount: number;
    workspaceEditMode: boolean;
    toggleWorkspaceEditMode: () => void;
    setPaletteOpen: (open: boolean) => void;
    setNotificationsOpen: (open: boolean) => void;
    setProfileOpen: (open: boolean) => void;
}

export function NavMorePopoverPanel({
    moreGroups,
    isItemActive,
    onClose,
}: {
    moreGroups: GroupedNavSection[];
    isItemActive: (item: NavItem) => boolean;
    onClose: () => void;
}) {
    return (
        <div className="space-y-3">
            {moreGroups.map((group) => (
                <div key={group.key} className="space-y-1">
                    <div className="px-2 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        {group.title}
                    </div>
                    <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2">
                        {group.items.map((item) => {
                            const Icon = item.icon;
                            const active = isItemActive(item);
                            return (
                                <Link
                                    key={item.id}
                                    to={item.path}
                                    activeOptions={{ exact: item.path === "/" }}
                                    aria-current={active ? "page" : undefined}
                                    onClick={onClose}
                                    className={`flex min-h-[38px] items-center gap-2 rounded-xl px-2.5 py-1.5 text-[12.5px] transition-colors ${
                                        active
                                            ? "sentinel-nav-pill-active font-semibold"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon className="h-3.5 w-3.5 shrink-0" />
                                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                                </Link>
                            );
                        })}
                    </div>
                </div>
            ))}
        </div>
    );
}

export function ShellHeaderAndPopovers({
    session,
    householdName,
    pathname,
    kioskMode,
    showLcdMarquee,
    showTopNavBar,
    headerStyle,
    showDesktopAiFooter,
    activeSkin,
    allSkins,
    activeTheme,
    allThemes,
    appearance,
    selectSkin,
    selectTheme,
    currentNav,
    primaryItems,
    moreGroups,
    isItemActive,
    aiDockOpen,
    toggleAiDock,
    wsStatus,
    showWsBanner,
    onReconnectWs,
    clockText,
    weatherConfigured,
    weatherData,
    weatherLoc,
    WeatherIcon,
    weatherOpen,
    setWeatherOpen,
    themeMenuOpen,
    setThemeMenuOpen,
    updateReady,
    onApplyUpdate,
    overrides,
    unreadNotifCount,
    workspaceEditMode,
    toggleWorkspaceEditMode,
    setPaletteOpen,
    setNotificationsOpen,
    setProfileOpen,
}: ShellHeaderAndPopoversProps) {
    const [topbarMoreOpen, setTopbarMoreOpen] = useState(false);
    const [lastPathname, setLastPathname] = useState(pathname);
    if (lastPathname !== pathname) {
        setLastPathname(pathname);
        if (topbarMoreOpen) setTopbarMoreOpen(false);
    }

    const isMoreActive = moreGroups.some((group) => group.items.some((item) => isItemActive(item)));

    return (
        <>
            {/* Winamp / Cyberdeck Recessed LCD Telemetry Marquee (desktop & tablet) */}
            {showLcdMarquee && !kioskMode && (
                <div
                    data-skin-slot="lcd"
                    className="hidden shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-terminal)] px-4 py-1.5 font-mono text-[11.5px] tracking-wider md:flex"
                >
                    <div className="flex min-w-0 items-center gap-3">
                        <span className="sentinel-lcd-led inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
                        <span className="truncate font-bold uppercase text-[var(--accent)]">
                            {householdName}
                            {" // "}
                            {activeSkin.name}
                        </span>
                        <span className="hidden text-[var(--text-muted)] lg:inline">
                            [{currentNav?.label ?? "HOME"}]
                        </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-4 tabular-nums">
                        <span className="text-[var(--text-secondary)]">
                            SYNC:{wsStatus.state.toUpperCase()}
                        </span>
                        {weatherConfigured && weatherData && (
                            <button
                                type="button"
                                onClick={() => setWeatherOpen((o) => !o)}
                                className="cursor-pointer text-[var(--accent)] hover:underline"
                            >
                                {weatherLoc.label.toUpperCase()} {weatherData.current.temperature}°
                                {weatherLoc.unit}
                            </button>
                        )}
                        <span className="font-bold text-[var(--accent)]">{clockText}</span>
                    </div>
                </div>
            )}

            {/* Horizontal Top Navigation Deck (for `topbar` & `compact-strip` skins on desktop/tablet) */}
            {showTopNavBar && !kioskMode && (
                <header
                    data-skin-slot="topbar"
                    className="hidden shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 px-4 py-2 backdrop-blur-xl md:flex"
                >
                    <Link
                        to="/"
                        className="flex shrink-0 items-center gap-2.5 text-[15px] font-semibold tracking-tight text-[var(--text-primary)] no-underline"
                    >
                        <SentinelLogo size={26} />
                        <span className="max-w-[140px] truncate">{householdName}</span>
                    </Link>
                    <nav
                        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1"
                        aria-label="Primary top navigation"
                    >
                        {primaryItems.map((item) => {
                            const Icon = item.icon;
                            const active = isItemActive(item);
                            if (item.id === "assistant" && showDesktopAiFooter) {
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onClick={toggleAiDock}
                                        aria-pressed={aiDockOpen}
                                        className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                                            active
                                                ? "sentinel-nav-pill-active font-semibold"
                                                : aiDockOpen
                                                  ? "border border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 font-semibold text-[var(--accent)]"
                                                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                        <span>{item.shortLabel}</span>
                                    </button>
                                );
                            }
                            return (
                                <Link
                                    key={item.id}
                                    to={item.path}
                                    activeOptions={{ exact: item.path === "/" }}
                                    aria-current={active ? "page" : undefined}
                                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                                        active
                                            ? "sentinel-nav-pill-active font-semibold"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon className="h-3.5 w-3.5 shrink-0" />
                                    <span>{item.shortLabel}</span>
                                </Link>
                            );
                        })}
                        {moreGroups.length > 0 && (
                            <Popover.Root
                                open={topbarMoreOpen}
                                onOpenChange={(next) => {
                                    if (next) {
                                        setWeatherOpen(false);
                                        setThemeMenuOpen(false);
                                    }
                                    setTopbarMoreOpen(next);
                                }}
                            >
                                <Popover.Trigger
                                    aria-label="More pages"
                                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                                        topbarMoreOpen || isMoreActive
                                            ? "sentinel-nav-pill-active font-semibold"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
                                    <span>More</span>
                                    <ChevronDown
                                        className={`h-3 w-3 shrink-0 transition-transform duration-150 ${
                                            topbarMoreOpen ? "rotate-180" : ""
                                        }`}
                                    />
                                </Popover.Trigger>
                                <Popover.Portal>
                                    <Popover.Positioner
                                        side="bottom"
                                        align="end"
                                        sideOffset={8}
                                        className="z-[86]"
                                    >
                                        <Popover.Popup className="sentinel-modal-in sentinel-elevated-panel max-h-[min(72dvh,560px)] w-[min(380px,calc(100vw-24px))] overflow-y-auto rounded-2xl p-3">
                                            <NavMorePopoverPanel
                                                moreGroups={moreGroups}
                                                isItemActive={isItemActive}
                                                onClose={() => setTopbarMoreOpen(false)}
                                            />
                                        </Popover.Popup>
                                    </Popover.Positioner>
                                </Popover.Portal>
                            </Popover.Root>
                        )}
                    </nav>
                    <div className="flex shrink-0 items-center gap-1">
                        {updateReady && (
                            <button
                                type="button"
                                onClick={onApplyUpdate}
                                title="Sentinel update ready — click to reload"
                                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/80 px-2.5 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                            >
                                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                                <span>Update</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => setPaletteOpen(true)}
                            title="Search (⌘K)"
                            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            <Search className="h-3.5 w-3.5 shrink-0" />
                            <KbdChord
                                keys={formatShortcutParts(
                                    resolveShortcutKey("command_palette.open", overrides),
                                )}
                                size="xs"
                            />
                        </button>
                        <button
                            type="button"
                            onClick={() => setNotificationsOpen(true)}
                            title={
                                unreadNotifCount > 0
                                    ? `Notifications (${unreadNotifCount} unread)`
                                    : "Notification Center"
                            }
                            aria-label="Notification Center"
                            className="relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <Bell className="h-4 w-4" />
                            {unreadNotifCount > 0 && (
                                <span className="absolute top-0.5 right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[9.5px] font-bold text-[var(--accent-fg)]">
                                    {unreadNotifCount > 9 ? "9+" : unreadNotifCount}
                                </span>
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setTopbarMoreOpen(false);
                                setThemeMenuOpen(false);
                                setWeatherOpen((o) => !o);
                            }}
                            title={
                                weatherConfigured
                                    ? `Weather in ${weatherLoc.label}`
                                    : "Set home city for weather"
                            }
                            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            <WeatherIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="font-mono tabular-nums">
                                {weatherConfigured && weatherData
                                    ? `${weatherData.current.temperature}°`
                                    : "Set city"}
                            </span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setTopbarMoreOpen(false);
                                setWeatherOpen(false);
                                setThemeMenuOpen((o) => !o);
                            }}
                            title={`Skin: ${activeSkin.name} · Theme: ${activeTheme.name}`}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                        >
                            <Palette className="h-4 w-4" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setProfileOpen(true)}
                            title={session.display_name || session.username}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full hover:ring-2 hover:ring-[var(--accent)]/50"
                        >
                            <UserAvatar
                                username={session.username}
                                displayName={session.display_name}
                                avatarUrl={session.avatar_data_url}
                                size="sm"
                            />
                        </button>
                    </div>
                </header>
            )}

            {/* Mobile Top Bar (<md only): solid opaque plate prevents iOS 26 top progressive fade/blur */}
            <header
                data-skin-slot="header"
                className="safe-pt-header relative z-[61] shrink-0 border-b border-[var(--border-subtle)]/55 bg-[var(--bg-canvas)] md:hidden"
            >
                <div className="flex h-13 items-center justify-between gap-1.5 px-3 sm:px-4">
                    <Link
                        to="/"
                        className="group flex min-w-0 items-center gap-2 text-[var(--text-primary)] no-underline"
                    >
                        <SentinelLogo size={22} />
                        <h1 className="truncate text-[17px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
                            {currentNav?.id === "launcher"
                                ? householdName
                                : (currentNav?.label ?? householdName)}
                        </h1>
                    </Link>
                    <div className="flex shrink-0 items-center gap-0.5">
                        {updateReady && (
                            <button
                                type="button"
                                onClick={onApplyUpdate}
                                aria-label="Apply Sentinel update"
                                title="Update ready — tap to reload"
                                className="relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)] transition active:scale-95"
                            >
                                <RefreshCw className="h-[17px] w-[17px]" />
                                <span className="absolute top-2 right-2 h-2 w-2 animate-pulse rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-canvas)]" />
                            </button>
                        )}
                        {pathname === "/" && (
                            <button
                                type="button"
                                onClick={toggleWorkspaceEditMode}
                                aria-label={
                                    workspaceEditMode ? "Done editing dashboard" : "Customize dashboard"
                                }
                                title={workspaceEditMode ? "Done editing" : "Customize dashboard"}
                                className={`flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition active:scale-95 ${
                                    workspaceEditMode
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {workspaceEditMode ? (
                                    <Check className="h-[18px] w-[18px]" />
                                ) : (
                                    <Pencil className="h-[17px] w-[17px]" />
                                )}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => setNotificationsOpen(true)}
                            aria-label={
                                unreadNotifCount > 0
                                    ? `Notifications (${unreadNotifCount} unread)`
                                    : "Notification Center"
                            }
                            className="relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <Bell className="h-[18px] w-[18px]" />
                            {unreadNotifCount > 0 && (
                                <span className="absolute top-1.5 right-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[9px] font-bold text-[var(--accent-fg)] ring-2 ring-[var(--bg-canvas)]">
                                    {unreadNotifCount > 9 ? "9+" : unreadNotifCount}
                                </span>
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={() => setPaletteOpen(true)}
                            aria-label="Search Sentinel"
                            className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <Search className="h-[18px] w-[18px]" />
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setThemeMenuOpen(false);
                                setWeatherOpen((o) => !o);
                            }}
                            aria-label={weatherConfigured ? "Local weather" : "Set home city"}
                            className="ml-0.5 flex h-10 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/90 px-2.5 font-mono text-[12px] font-semibold text-[var(--text-primary)] active:scale-95"
                        >
                            <WeatherIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>
                                {weatherConfigured && weatherData
                                    ? `${weatherData.current.temperature}°`
                                    : "City"}
                            </span>
                        </button>
                    </div>
                </div>
            </header>

            {/* Weather Popover (lazy-loaded so MapLibre GL stays out of the initial entry bundle) */}
            {weatherOpen && (
                <Suspense fallback={null}>
                    <WeatherPillPopover
                        onClose={() => setWeatherOpen(false)}
                        rightRailDesktop={!showTopNavBar && headerStyle !== "minimal"}
                    />
                </Suspense>
            )}

            {/* Shared Theme Switcher Popover (anchored beside right-gutter rail on desktop, top-right on mobile/topbar) */}
            {themeMenuOpen && (
                <>
                    <div
                        className="fixed inset-0 z-[84]"
                        onClick={() => setThemeMenuOpen(false)}
                        aria-hidden="true"
                    />
                    <div
                        className={`sentinel-modal-in sentinel-elevated-panel fixed top-[calc(max(1rem,env(safe-area-inset-top))+3.5rem)] right-4 z-[86] w-[min(304px,calc(100vw-24px))] overflow-hidden rounded-2xl p-2 ${
                            !showTopNavBar && headerStyle !== "minimal"
                                ? "md:top-4 md:right-[4.5rem]"
                                : "md:right-8"
                        }`}
                    >
                        <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Layout Skins
                        </div>
                        <div className="mb-2 grid grid-cols-2 gap-1 px-1">
                            {allSkins.slice(0, 6).map((s) => {
                                const isCurrent = s.id === activeSkin.id;
                                return (
                                    <button
                                        key={s.id}
                                        type="button"
                                        onClick={() => {
                                            selectSkin(s.id);
                                            setThemeMenuOpen(false);
                                        }}
                                        className={`flex cursor-pointer items-center justify-between gap-1.5 rounded-xl border px-2.5 py-2 text-left text-[12px] transition-colors ${
                                            isCurrent
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                                : "border-[var(--border-subtle)]/60 bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <span className="truncate">{s.name}</span>
                                        {isCurrent && <Check className="h-3.5 w-3.5 shrink-0" />}
                                    </button>
                                );
                            })}
                        </div>
                        <div className="border-t border-[var(--border-subtle)] px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Quick Palettes
                        </div>
                        <div className="max-h-80 space-y-0.5 overflow-y-auto">
                            {allThemes
                                .filter(
                                    (t) =>
                                        (appearance.favorite_themes ?? []).includes(t.id) ||
                                        t.id === activeTheme.id ||
                                        [
                                            "gruvbox-dark-medium",
                                            "gruvbox-light-medium",
                                            "catppuccin-mocha",
                                            "tokyo-night",
                                            "nord",
                                            "dracula",
                                            "rose-pine",
                                        ].includes(t.id),
                                )
                                .slice(0, 10)
                                .map((t) => {
                                    const isCurrent = t.id === activeTheme.id;
                                    return (
                                        <button
                                            key={t.id}
                                            type="button"
                                            onClick={() => {
                                                selectTheme(t.id);
                                                setThemeMenuOpen(false);
                                            }}
                                            className={`flex min-h-[42px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[14px] transition-colors ${
                                                isCurrent
                                                    ? "bg-[var(--accent-soft)] font-medium text-[var(--accent)]"
                                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <span className="flex min-w-0 items-center gap-2.5">
                                                <span className="flex shrink-0 items-center gap-0.5">
                                                    <span
                                                        className="h-3 w-3 rounded-full border border-black/20"
                                                        style={{
                                                            backgroundColor: t.palette.bgCanvas,
                                                        }}
                                                    />
                                                    <span
                                                        className="h-3 w-3 rounded-full border border-black/20"
                                                        style={{
                                                            backgroundColor: t.palette.accent,
                                                        }}
                                                    />
                                                    <span
                                                        className="h-3 w-3 rounded-full border border-black/20"
                                                        style={{
                                                            backgroundColor: t.palette.ok,
                                                        }}
                                                    />
                                                </span>
                                                <span className="truncate">{t.name}</span>
                                            </span>
                                            {isCurrent && <Check className="h-4 w-4 shrink-0" />}
                                        </button>
                                    );
                                })}
                        </div>
                        <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                            <Link
                                to="/themes"
                                onClick={() => setThemeMenuOpen(false)}
                                className="flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-[13.5px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                            >
                                <span>Skins & Theme Studio ({allSkins.length} skins)</span>
                                <span>→</span>
                            </Link>
                        </div>
                    </div>
                </>
            )}

            {showWsBanner && wsStatus.state !== "connected" && (
                <div
                    className={`shrink-0 border-b border-[var(--border-subtle)] bg-[var(--status-warn-bg)] px-4 py-2 text-[13.5px] text-[var(--status-warn)] sm:px-6 ${
                        !showTopNavBar && headerStyle !== "minimal"
                            ? "md:pr-[4.75rem] lg:pl-7 lg:pr-[5rem]"
                            : "lg:px-8"
                    }`}
                >
                    <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 break-words">
                            Live connection is <strong>{wsStatus.state}</strong>
                            {wsStatus.reconnectAttempts > 0
                                ? ` (attempt ${wsStatus.reconnectAttempts})`
                                : ""}{" "}
                            — updates will sync automatically once reconnected.
                        </span>
                        <button
                            type="button"
                            onClick={onReconnectWs}
                            className="cursor-pointer rounded-lg border border-[var(--status-warn)]/40 bg-[var(--bg-surface)]/60 px-3 py-1.5 text-xs font-medium text-[var(--status-warn)] hover:bg-[var(--bg-surface)]"
                        >
                            Reconnect
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}

export function ShellGestureOverlays({
    ptr,
    edgeBack,
}: {
    ptr: PullToRefreshState;
    edgeBack: EdgeSwipeBackState;
}) {
    return (
        <>
            {/* Rubber-band Pull-to-Refresh Pill (Mobile PWA) */}
            {(ptr.pullPx > 4 || ptr.refreshing) && (
                <div
                    aria-live="polite"
                    className="pointer-events-none sticky top-1 z-30 -mb-10 flex justify-center md:hidden"
                    style={{
                        transform: `translate3d(0, ${Math.max(0, ptr.pullPx - 46)}px, 0)`,
                        opacity: ptr.refreshing ? 1 : Math.min(1, ptr.progress * 1.15),
                    }}
                >
                    <div
                        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11.5px] font-semibold shadow-lg backdrop-blur-xl transition-colors ${
                            ptr.armed || ptr.refreshing
                                ? "border-[var(--accent)]/50 bg-[var(--bg-elevated)]/95 text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 text-[var(--text-secondary)]"
                        }`}
                    >
                        <RefreshCw
                            className={`h-3.5 w-3.5 ${ptr.refreshing ? "animate-spin" : ""}`}
                            style={
                                ptr.refreshing
                                    ? undefined
                                    : { transform: `rotate(${Math.round(ptr.progress * 270)}deg)` }
                            }
                        />
                        <span>
                            {ptr.refreshing ? "Refreshing…" : ptr.armed ? "Release to sync" : "Pull to sync"}
                        </span>
                    </div>
                </div>
            )}

            {/* Left-Edge Swipe-Back Floating Chevron Pill (Mobile PWA) */}
            {edgeBack.active && (
                <div
                    aria-hidden="true"
                    className="pointer-events-none fixed top-1/2 left-0 z-50 -translate-y-1/2 md:hidden"
                    style={{
                        transform: `translate3d(${Math.min(34, edgeBack.offsetX * 0.35) - 18}px, -50%, 0) scale(${
                            0.85 + edgeBack.progress * 0.2
                        })`,
                        opacity: Math.min(1, edgeBack.progress * 1.3),
                    }}
                >
                    <div
                        className={`flex h-12 w-10 items-center justify-center rounded-r-full border border-l-0 shadow-xl backdrop-blur-xl transition-colors ${
                            edgeBack.armed
                                ? "border-[var(--accent)]/60 bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 text-[var(--text-primary)]"
                        }`}
                    >
                        <ChevronLeft className="h-5 w-5" />
                    </div>
                </div>
            )}
        </>
    );
}
