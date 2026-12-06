import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Download,
    Eye,
    Gift,
    Keyboard,
    LogOut,
    Bell,
    Maximize2,
    Minimize2,
    Palette,
    PanelLeftClose,
    PanelLeftOpen,
    Pencil,
    QrCode,
    RefreshCw,
    Rss,
    Search,
    Sparkles,
    Users,
} from "lucide-react";
import { api, sentinelQueries, type AuthSessionInfo, type DeviceCommandWsMessage } from "../api/client";
import type { SentinelWsClient, WsStatusSnapshot } from "../api/wsClient";
import { useSession } from "../auth/useSession";
import { useEdgeSwipeBack } from "../hooks/useEdgeSwipeBack";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import { useVisualViewportKeyboard } from "../hooks/useVisualViewportKeyboard";
import { formatShortcutParts, resolveShortcutKey, type ShortcutOverrides } from "../hotkeys/registry";
import { getVisibleNavItems, recordRecentDestination, type NavItem } from "../navigation/registry";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { formatRouteLabel, getLocalDeviceIdentity } from "../pwa/deviceIdentity";
import { hydrateMobilePrefsFromServer, useMobilePrefs } from "../pwa/mobilePreferences";
import { applyPwaUpdate, promptNativeInstall, usePwa } from "../pwa/usePwa";
import { useAiDockStore } from "../store/aiDockStore";
import { toast } from "../store/toastStore";
import { useUiStore } from "../store/uiStore";
import { useTheme } from "../theme/useTheme";
import { CommandPalette } from "./CommandPalette";
import { DailyBriefModal } from "./DailyBriefModal";
import { DesktopAiChatWindow, DesktopAiFooterBar } from "./DesktopAiChatDock";
import { GuestWifiPassModal } from "./GuestWifiCard";
import { MobileNavSheet } from "./MobileNavSheet";
import { NotificationCenterDrawer } from "./NotificationCenterDrawer";
import { OnboardingWizard } from "./OnboardingWizard";
import { ProfileEditorModal } from "./ProfileEditorModal";
import { PwaBanners, PwaInstallSheet } from "./PwaManager";
import { RoleInspectionBanner } from "./RoleInspectionBanner";
import { SentinelLogo } from "./SentinelLogo";
import { ShortcutsModal } from "./ShortcutsModal";
import { ToastViewport } from "./ToastViewport";
import { UserAvatar } from "./UserAvatar";
import { WallDashboardOverlay } from "./WallDashboardOverlay";
import { WeatherPillPopover } from "./WeatherPillPopover";
import { KbdChord, StatusDot } from "./ui";

const NAV_SECTIONS: Array<{ title: string; ids: readonly string[] }> = [
    {
        title: "Home",
        ids: ["launcher", "security", "lights", "climate", "weather", "radar", "reader"],
    },
    {
        title: "House",
        ids: ["house", "automations", "stats", "network"],
    },
];

// Used by compact rail, horizontal topbar, and desktop dock skins so Assistant is always front-and-center.
const PRIMARY_NAV_IDS = [
    "launcher",
    "assistant",
    "security",
    "lights",
    "climate",
    "weather",
    "radar",
    "reader",
    "house",
    "automations",
    "stats",
    "network",
] as const;

const SECONDARY_NAV_IDS = [
    "appliances",
    "homekit",
    "system",
    "themes",
    "integrations",
    "activity",
    "ai-api",
    "trust",
    "runtime",
    "resources",
    "apps",
    "lab",
] as const;

function useLiveClock(enabled: boolean): string {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        if (!enabled) return;
        const id = window.setInterval(() => setNow(new Date()), 15_000);
        return () => window.clearInterval(id);
    }, [enabled]);
    return now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function AppShell({
    session,
    wsClient,
    onLogout,
    children,
}: {
    session: AuthSessionInfo;
    wsClient: SentinelWsClient;
    onLogout: () => void;
    children: ReactNode;
}) {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { activeTheme, allThemes, activeSkin, allSkins, appearance, selectTheme, selectSkin } = useTheme();
    const {
        canAccessPath,
        canAccessSection,
        canImpersonate,
        isImpersonating,
        impersonateRole,
        updateMyProfile,
        isSwitchingRole,
    } = useSession();
    const [themeMenuOpen, setThemeMenuOpen] = useState(false);
    const [weatherOpen, setWeatherOpen] = useState(false);
    const [installSheetOpen, setInstallSheetOpen] = useState(false);
    const [guestWifiOpen, setGuestWifiOpen] = useState(false);
    const [profileOpen, setProfileOpen] = useState(false);
    const [inspectMenuOpen, setInspectMenuOpen] = useState(false);
    const [onboardingDismissed, setOnboardingDismissed] = useState(false);
    const [wrappedSeason] = useState(() => {
        const now = new Date();
        return { isDecember: now.getMonth() === 11, year: now.getFullYear() };
    });
    const [wrappedOpened, setWrappedOpened] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;
        try {
            return window.localStorage.getItem(`sentinel.wrapped.opened.${wrappedSeason.year}`) === "1";
        } catch {
            return false;
        }
    });
    useEffect(() => {
        const onOpened = () => setWrappedOpened(true);
        window.addEventListener("sentinel:wrapped-opened", onOpened);
        return () => window.removeEventListener("sentinel:wrapped-opened", onOpened);
    }, []);
    const { data: feedsList = [] } = useQuery({
        ...sentinelQueries.feeds(),
        staleTime: 60_000,
    });
    const unreadFeedCount = useMemo(
        () => feedsList.reduce((sum, f) => sum + (f.unread_count || 0), 0),
        [feedsList],
    );

    const wrappedUnopened = wrappedSeason.isDecember && !wrappedOpened;
    const pwa = usePwa();
    const { data: weatherData, location: weatherLoc, configured: weatherConfigured } = useLocalWeather();
    const WeatherIcon = describeWmoCode(weatherData?.current.weatherCode ?? 0).Icon;

    const { data: householdProfile } = useQuery({
        queryKey: ["preference", "household_profile"],
        queryFn: () => api.getPreference("household_profile"),
        staleTime: 10 * 60_000,
        retry: false,
    });
    const { data: onboardingPref, isFetched: onboardingPrefLoaded } = useQuery({
        queryKey: ["preference", "onboarding_completed"],
        queryFn: () => api.getPreference("onboarding_completed"),
        staleTime: 10 * 60_000,
        retry: false,
    });
    const { data: existingIntegrations, isFetched: integrationsLoaded } = useQuery({
        queryKey: ["integrations"],
        queryFn: api.listIntegrations,
        staleTime: 60_000,
        enabled: session.scopes.includes("admin"),
    });
    const onboardingAlreadyDone =
        onboardingPref &&
        typeof onboardingPref === "object" &&
        Boolean((onboardingPref as Record<string, unknown>).completed);
    const showFirstRunWizard =
        !onboardingDismissed &&
        session.scopes.includes("admin") &&
        onboardingPrefLoaded &&
        integrationsLoaded &&
        !onboardingAlreadyDone &&
        (existingIntegrations?.length ?? 0) === 0;
    const householdName =
        householdProfile &&
        typeof householdProfile === "object" &&
        typeof (householdProfile as Record<string, unknown>).name === "string" &&
        String((householdProfile as Record<string, unknown>).name).trim().length > 0
            ? String((householdProfile as Record<string, unknown>).name).trim()
            : "Sentinel";

    const { data: availableRoles = [] } = useQuery({
        queryKey: ["roles"],
        queryFn: api.listRoles,
        enabled: canImpersonate && inspectMenuOpen,
        staleTime: 30_000,
    });

    const handleInstallApp = async () => {
        if (pwa.canNativeInstall) {
            await promptNativeInstall();
            return;
        }
        setInstallSheetOpen(true);
    };

    // Persisted & global UI state powered by Zustand
    const sidebarRail = useUiStore((s) => s.sidebarRail);
    const setSidebarRail = useUiStore((s) => s.setSidebarRail);
    const kioskMode = useUiStore((s) => s.kioskMode);
    const toggleKioskStore = useUiStore((s) => s.toggleKioskMode);
    const systemNavExpanded = useUiStore((s) => s.systemNavExpanded);
    const toggleSystemNav = useUiStore((s) => s.toggleSystemNav);
    const paletteOpen = useUiStore((s) => s.paletteOpen);
    const [notificationsOpen, setNotificationsOpen] = useState(false);
    const [dailyBriefOpen, setDailyBriefOpen] = useState(false);
    const setPaletteOpen = useUiStore((s) => s.setPaletteOpen);
    const togglePalette = useUiStore((s) => s.togglePalette);
    const shortcutsOpen = useUiStore((s) => s.shortcutsOpen);
    const setShortcutsOpen = useUiStore((s) => s.setShortcutsOpen);
    const toggleShortcuts = useUiStore((s) => s.toggleShortcuts);
    const mobileMenuOpen = useUiStore((s) => s.mobileMenuOpen);
    const setMobileMenuOpen = useUiStore((s) => s.setMobileMenuOpen);
    const workspaceEditMode = useUiStore((s) => s.workspaceEditMode);
    const toggleWorkspaceEditMode = useUiStore((s) => s.toggleWorkspaceEditMode);

    const [wsStatus, setWsStatus] = useState<WsStatusSnapshot>(() => wsClient.getStatus());
    const [showWsBanner, setShowWsBanner] = useState(false);
    const pathname = useRouterState({ select: (s) => s.location.pathname });

    const clockText = useLiveClock(true);

    // Subscribe to WebSocket status and debounce the outage banner so normal page loads
    // and quick iOS/iPadOS Safari wake reconnects never flicker
    useEffect(() => {
        let bannerTimer: number | null = null;
        const clearTimer = () => {
            if (bannerTimer !== null) {
                window.clearTimeout(bannerTimer);
                bannerTimer = null;
            }
        };
        const unsub = wsClient.onStatus((next) => {
            setWsStatus(next);
            clearTimer();
            if (next.state === "connected") {
                setShowWsBanner(false);
            } else {
                const delayMs = next.state === "connecting" ? 4_500 : 3_500;
                bannerTimer = window.setTimeout(() => setShowWsBanner(true), delayMs);
            }
        });
        return () => {
            clearTimer();
            unsub();
        };
    }, [wsClient]);

    const { data: shortcutsPref } = useQuery({
        queryKey: ["preference", "shortcuts", session.user_id],
        queryFn: () => api.getPreference("shortcuts") as Promise<{ overrides?: ShortcutOverrides }>,
        staleTime: 60_000,
    });
    const overrides: ShortcutOverrides = shortcutsPref?.overrides ?? {};

    const saveShortcutsMut = useMutation({
        mutationFn: (next: ShortcutOverrides) =>
            api.putPreference("shortcuts", { schema_version: 1, overrides: next }),
        onSuccess: (_data, next) => {
            queryClient.setQueryData(["preference", "shortcuts", session.user_id], {
                schema_version: 1,
                overrides: next,
            });
        },
    });

    const { data: workspaces = [] } = useQuery(sentinelQueries.workspaces());

    const items = useMemo(
        () => getVisibleNavItems().filter((item) => canAccessPath(item.path)),
        [canAccessPath],
    );
    const currentNav =
        items
            .filter((i) =>
                i.path === "/" ? pathname === "/" : pathname === i.path || pathname.startsWith(`${i.path}/`),
            )
            .sort((a, b) => b.path.length - a.path.length)[0] ?? null;

    const { primaryItems, secondaryItems } = useMemo(() => {
        const primary = PRIMARY_NAV_IDS.map((id) => items.find((i) => i.id === id)).filter(
            (i): i is NavItem => Boolean(i),
        );
        const secondary = SECONDARY_NAV_IDS.map((id) => items.find((i) => i.id === id)).filter(
            (i): i is NavItem => Boolean(i),
        );
        return { primaryItems: primary, secondaryItems: secondary };
    }, [items]);

    const onSecondaryRoute = Boolean(currentNav && secondaryItems.some((item) => item.id === currentNav.id));

    useEffect(() => {
        if (currentNav) {
            recordRecentDestination(currentNav.path, currentNav.label);
        }
    }, [currentNav]);

    // Broadcast this device's live presence (route, PWA mode, Wall Mode) over /api/v1/ws
    useEffect(() => {
        const identity = getLocalDeviceIdentity();
        wsClient.setDevicePresence({
            ...identity,
            is_pwa: pwa.isStandalone || identity.is_pwa,
            current_route: pathname || "/",
            kiosk_mode: kioskMode,
        });
    }, [wsClient, pathname, kioskMode, pwa.isStandalone]);

    // Handle remote device handoff & sign-out commands targeting this device
    useEffect(() => {
        if (typeof window === "undefined") return;
        const myId = getLocalDeviceIdentity().device_id;
        const onDeviceCommand = (ev: Event) => {
            const detail = (ev as CustomEvent<DeviceCommandWsMessage>).detail;
            if (!detail || detail.target_device_id !== myId) return;
            const sender = detail.from_device_name?.trim() || "another device";
            switch (detail.action) {
                case "navigate": {
                    const targetPath =
                        typeof detail.payload?.path === "string" && detail.payload.path.startsWith("/")
                            ? detail.payload.path
                            : "/";
                    if (useUiStore.getState().kioskMode) {
                        useUiStore.getState().setKioskMode(false);
                    }
                    void navigate({ to: targetPath });
                    toast.info(`Opened ${formatRouteLabel(targetPath)} · sent from ${sender}`);
                    break;
                }
                case "wall_mode": {
                    const enabled = Boolean(detail.payload?.enabled);
                    useUiStore.getState().setKioskMode(enabled);
                    toast.info(
                        enabled
                            ? `Wall Dashboard enabled by ${sender}`
                            : `Wall Dashboard closed by ${sender}`,
                    );
                    break;
                }
                case "reload":
                    window.location.reload();
                    break;
                case "ping":
                    toast.info(`Ping from ${sender}`, 4000);
                    break;
                case "revoke":
                    toast.err("This device was signed out remotely.", 5000);
                    onLogout();
                    break;
                default:
                    break;
            }
        };
        window.addEventListener("sentinel:device-command", onDeviceCommand);
        return () => window.removeEventListener("sentinel:device-command", onDeviceCommand);
    }, [navigate, onLogout]);

    const aiDockOpen = useAiDockStore((s) => s.open);
    const toggleAiDock = useAiDockStore((s) => s.toggleChat);

    // Centralized keyboard shortcuts via @tanstack/react-hotkeys
    useHotkey(resolveShortcutKey("command_palette.open", overrides), () => togglePalette(), {
        ignoreInputs: false,
    });
    useHotkey(
        resolveShortcutKey("assistant.open", overrides),
        () => {
            if (typeof window !== "undefined" && window.innerWidth >= 768) {
                toggleAiDock();
            } else {
                void navigate({ to: "/assistant" });
            }
        },
        { ignoreInputs: false },
    );
    useHotkey(resolveShortcutKey("shortcuts.help", overrides), () => toggleShortcuts(), {
        ignoreInputs: true,
    });
    useHotkey(resolveShortcutKey("nav.workspace", overrides), () => void navigate({ to: "/" }), {
        ignoreInputs: true,
    });
    useHotkey(resolveShortcutKey("nav.apps", overrides), () => void navigate({ to: "/apps" }), {
        ignoreInputs: true,
    });
    useHotkey(resolveShortcutKey("nav.reader", overrides), () => void navigate({ to: "/reader" }), {
        ignoreInputs: true,
    });
    useHotkey(resolveShortcutKey("nav.themes", overrides), () => void navigate({ to: "/themes" }), {
        ignoreInputs: true,
    });
    useHotkey(resolveShortcutKey("nav.overview", overrides), () => void navigate({ to: "/overview" }), {
        ignoreInputs: true,
    });
    useHotkey(resolveShortcutKey("nav.security", overrides), () => void navigate({ to: "/security" }), {
        ignoreInputs: true,
    });

    const handleToggleKiosk = () => {
        const entering = !kioskMode;
        toggleKioskStore();
        if (typeof document === "undefined") return;
        const docEl = document.documentElement as HTMLElement & {
            webkitRequestFullscreen?: () => Promise<void> | void;
        };
        const doc = document as Document & {
            webkitFullscreenElement?: Element | null;
            webkitExitFullscreen?: () => Promise<void> | void;
        };
        if (entering) {
            const req = docEl.requestFullscreen ?? docEl.webkitRequestFullscreen;
            if (typeof req === "function") {
                void Promise.resolve(req.call(docEl)).catch(() => {});
            }
        } else if (doc.fullscreenElement || doc.webkitFullscreenElement) {
            const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
            if (typeof exit === "function") {
                void Promise.resolve(exit.call(doc)).catch(() => {});
            }
        }
    };

    const wsTone =
        wsStatus.state === "connected"
            ? "ok"
            : wsStatus.state === "reconnecting" || wsStatus.state === "connecting"
              ? "warn"
              : "err";

    const isItemActive = (item: NavItem) =>
        item.path === "/" ? pathname === "/" : pathname === item.path || pathname.startsWith(`${item.path}/`);

    const isAssistantRoute = pathname === "/assistant" || pathname.startsWith("/assistant/");
    const isRadarRoute = pathname === "/radar" || pathname.startsWith("/radar/");
    const mainRef = useRef<HTMLElement | null>(null);
    const mobilePrefs = useMobilePrefs();
    const { keyboardOpen } = useVisualViewportKeyboard();

    // Hydrate user's saved mobile preferences (custom dock tabs, haptics, gestures) from server
    const { data: mobilePrefsServer } = useQuery({
        queryKey: ["preference", "mobile_experience", session.user_id],
        queryFn: () => api.getPreference("mobile_experience"),
        staleTime: 10 * 60_000,
        retry: false,
    });
    const { data: notifFeed } = useQuery({
        queryKey: ["notifications"],
        queryFn: () => api.listNotifications(50),
        staleTime: 25_000,
        refetchInterval: 30_000,
        retry: false,
    });
    const unreadNotifCount = notifFeed?.unread_count ?? 0;
    useEffect(() => {
        if (mobilePrefsServer) {
            hydrateMobilePrefsFromServer(mobilePrefsServer);
        }
    }, [mobilePrefsServer]);

    const handlePullRefresh = useCallback(async () => {
        if (wsClient.getStatus().state !== "connected") {
            wsClient.reconnectNow();
        }
        await queryClient.invalidateQueries({ refetchType: "active" });
    }, [queryClient, wsClient]);

    const ptr = usePullToRefresh({
        scrollRef: mainRef,
        enabled:
            mobilePrefs.pullToRefreshEnabled &&
            !isAssistantRoute &&
            !isRadarRoute &&
            !kioskMode &&
            !mobileMenuOpen,
        onRefresh: handlePullRefresh,
    });

    const handleEdgeBack = useCallback(() => {
        if (window.history.length > 1) {
            window.history.back();
        } else {
            void navigate({ to: "/" });
        }
    }, [navigate]);

    const edgeBack = useEdgeSwipeBack({
        enabled:
            mobilePrefs.edgeSwipeBackEnabled &&
            pathname !== "/" &&
            !kioskMode &&
            !mobileMenuOpen &&
            !paletteOpen,
        onBack: handleEdgeBack,
    });

    const scrollMainToTop = useCallback(() => {
        const el = mainRef.current;
        if (el) {
            el.scrollTo({ top: 0, behavior: "smooth" });
        }
        window.scrollTo({ top: 0, behavior: "smooth" });
    }, []);

    const effectiveRail = kioskMode || sidebarRail;
    const shellLayout = activeSkin.layout.shell;
    const headerStyle = activeSkin.layout.header;
    const showSidebar = shellLayout === "sidebar" || shellLayout === "sidebar-right";
    const isRightSidebar = shellLayout === "sidebar-right";
    const showTopNavBar = shellLayout === "topbar" || shellLayout === "compact-strip";
    const showDesktopDock = shellLayout === "dock-bottom" || shellLayout === "compact-strip";
    const showDesktopAiFooter = !kioskMode && !showDesktopDock && canAccessPath("/assistant");
    const showLcdMarquee = headerStyle === "lcd-marquee" || activeSkin.layout.showTicker;
    const desktopAiShortcutLabel = formatShortcutParts(resolveShortcutKey("assistant.open", overrides)).join(
        "",
    );
    const aiWindowOffsetClass =
        showSidebar && !isRightSidebar ? (effectiveRail ? "left-[96px]" : "left-[276px]") : "left-4";

    return (
        <div
            data-skin-slot="shell"
            className={`flex h-[var(--app-height)] w-full overflow-hidden bg-transparent text-[var(--text-primary)] ${
                isRightSidebar ? "md:flex-row-reverse" : ""
            }`}
        >
            {/* Solid top plate for iOS 26 standalone PWAs so WebKit disables progressive blur over the header */}
            {!kioskMode && <div className="ios-pwa-top-plate md:hidden" aria-hidden="true" />}
            {/* Tablet & Desktop Sidebar / Touch Rail (hidden on topbar / dock-bottom / compact-strip skins) */}
            {showSidebar && (
                <aside
                    data-skin-slot="sidebar"
                    className={`relative hidden shrink-0 flex-col bg-[var(--bg-surface)]/92 pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-xl transition-[width] duration-200 md:flex ${
                        showDesktopAiFooter
                            ? ""
                            : isRightSidebar
                              ? "border-l border-[var(--border-subtle)]/80 shadow-[inset_1px_0_0_rgba(255,255,255,0.03)]"
                              : "border-r border-[var(--border-subtle)]/80 shadow-[inset_-1px_0_0_rgba(255,255,255,0.03)]"
                    } ${effectiveRail ? "w-[84px]" : "w-[264px]"}`}
                >
                    {/* Crisp sidebar edge border that stops cleanly at the 16px concave footer curve */}
                    {showDesktopAiFooter && (
                        <span
                            aria-hidden="true"
                            className={`pointer-events-none absolute top-0 bottom-[54px] w-px bg-[var(--border-subtle)]/80 ${
                                isRightSidebar ? "left-0" : "right-0"
                            }`}
                        />
                    )}
                    {/* Brand Row */}
                    <div
                        className={`flex h-16 shrink-0 items-center border-b border-[var(--border-subtle)]/65 ${
                            effectiveRail ? "justify-center px-2.5" : "justify-between px-4.5"
                        }`}
                    >
                        <Link
                            to="/"
                            title="Sentinel Home"
                            className="group flex min-w-0 items-center gap-2.5 text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
                        >
                            <SentinelLogo size={effectiveRail ? 34 : 30} />
                            {!effectiveRail && <span className="truncate">{householdName}</span>}
                        </Link>

                        {!effectiveRail && (
                            <button
                                type="button"
                                onClick={() => setSidebarRail(true)}
                                title="Collapse sidebar"
                                aria-label="Collapse sidebar"
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <PanelLeftClose
                                    className={`h-4 w-4 ${isRightSidebar ? "-scale-x-100" : ""}`}
                                />
                            </button>
                        )}
                    </div>

                    {/* Top Utility Controls: Expand (when collapsed) & Search */}
                    <div
                        className={
                            effectiveRail
                                ? "flex flex-col items-center gap-1.5 px-2.5 pt-2.5 pb-1"
                                : "px-3.5 pt-3.5"
                        }
                    >
                        {effectiveRail ? (
                            <>
                                {!kioskMode && (
                                    <button
                                        type="button"
                                        onClick={() => setSidebarRail(false)}
                                        title="Expand sidebar"
                                        aria-label="Expand sidebar"
                                        className="flex h-9 w-full cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <PanelLeftOpen
                                            className={`h-[18px] w-[18px] ${isRightSidebar ? "-scale-x-100" : ""}`}
                                        />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setPaletteOpen(true)}
                                    title="Search (⌘K)"
                                    aria-label="Search Sentinel"
                                    className="flex h-9 w-full cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <Search className="h-[17px] w-[17px]" />
                                </button>
                            </>
                        ) : (
                            <div className="space-y-2">
                                <button
                                    type="button"
                                    onClick={() => setPaletteOpen(true)}
                                    className="flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 px-3.5 text-[13px] text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-[0.99]"
                                >
                                    <span className="inline-flex items-center gap-2 truncate">
                                        <Search className="h-3.5 w-3.5 shrink-0" />
                                        <span className="truncate">Search…</span>
                                    </span>
                                    <KbdChord
                                        keys={formatShortcutParts(
                                            resolveShortcutKey("command_palette.open", overrides),
                                        )}
                                        size="sm"
                                    />
                                </button>
                                {canAccessPath("/assistant") && (
                                    <button
                                        type="button"
                                        onClick={toggleAiDock}
                                        aria-pressed={aiDockOpen}
                                        className={`group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all duration-150 active:scale-[0.99] ${
                                            aiDockOpen || isAssistantRoute
                                                ? "sentinel-nav-pill-active border-[var(--accent)]/40 shadow-sm"
                                                : "border-[var(--accent)]/25 bg-[var(--accent-soft)]/55 text-[var(--text-primary)] hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)]"
                                        }`}
                                    >
                                        <span className="flex min-w-0 items-center gap-2.5">
                                            <span
                                                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                                                    aiDockOpen || isAssistantRoute
                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                        : "bg-[var(--accent)]/15 text-[var(--accent)] group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)]"
                                                } transition-colors`}
                                            >
                                                <Sparkles className="h-3.5 w-3.5" />
                                            </span>
                                            <span className="min-w-0">
                                                <span className="block truncate text-[13px] font-semibold leading-tight">
                                                    Sentinel AI
                                                </span>
                                                <span className="block truncate text-[11px] text-[var(--text-muted)]">
                                                    {aiDockOpen ? "Chat window open" : "Ask or control home"}
                                                </span>
                                            </span>
                                        </span>
                                        <KbdChord
                                            keys={formatShortcutParts(
                                                resolveShortcutKey("assistant.open", overrides),
                                            )}
                                            size="sm"
                                        />
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Grouped Finger-Friendly Navigation */}
                    <nav
                        className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${
                            effectiveRail
                                ? "no-scrollbar flex flex-col items-center gap-1.5 px-2 py-2.5"
                                : "space-y-5 px-3.5 py-4"
                        }`}
                        aria-label="Primary"
                    >
                        {effectiveRail ? (
                            primaryItems.map((item) => {
                                const isWrappedGift = item.id === "stats" && wrappedUnopened;
                                const Icon = isWrappedGift ? Gift : item.id === "system" ? Users : item.icon;
                                const label = isWrappedGift
                                    ? `${wrappedSeason.year} Home Wrapped`
                                    : item.id === "system"
                                      ? "People & Settings"
                                      : item.id === "themes"
                                        ? "Appearance"
                                        : item.label;
                                const shortLabel = isWrappedGift
                                    ? "Wrapped"
                                    : item.id === "system"
                                      ? "People"
                                      : item.shortLabel;
                                const active =
                                    item.id === "assistant"
                                        ? aiDockOpen || isItemActive(item)
                                        : isItemActive(item);
                                if (item.id === "assistant" && showDesktopAiFooter) {
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            onClick={toggleAiDock}
                                            title={label}
                                            aria-label={label}
                                            aria-pressed={aiDockOpen}
                                            className={`group relative flex w-full shrink-0 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 py-2.5 transition-all duration-150 active:scale-95 ${
                                                active
                                                    ? "sentinel-nav-pill-active font-semibold"
                                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <Icon className="h-[18px] w-[18px] shrink-0 text-[var(--accent)]" />
                                            <span className="max-w-full truncate text-[10.5px] font-medium leading-none">
                                                {shortLabel}
                                            </span>
                                        </button>
                                    );
                                }
                                return (
                                    <Link
                                        key={item.id}
                                        to={item.path}
                                        search={isWrappedGift ? { wrapped: "1" } : undefined}
                                        title={label}
                                        aria-label={label}
                                        className={`group relative flex w-full shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 py-2.5 transition-all duration-150 active:scale-95 ${
                                            isWrappedGift
                                                ? "sentinel-gift-unopened font-semibold"
                                                : active
                                                  ? "sentinel-nav-pill-active font-semibold"
                                                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Icon
                                            className={`h-[18px] w-[18px] shrink-0 ${
                                                isWrappedGift ? "text-[var(--accent)]" : ""
                                            }`}
                                        />
                                        <span className="max-w-full truncate text-[10.5px] font-medium leading-none">
                                            {shortLabel}
                                        </span>
                                        {item.id === "reader" && unreadFeedCount > 0 && (
                                            <span className="absolute top-1.5 right-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[9px] font-bold text-[var(--accent-fg)]">
                                                {unreadFeedCount > 99 ? "99+" : unreadFeedCount}
                                            </span>
                                        )}
                                    </Link>
                                );
                            })
                        ) : (
                            <>
                                {NAV_SECTIONS.map((section) => {
                                    const sectionItems = section.ids
                                        .map((id) => items.find((i) => i.id === id))
                                        .filter((i): i is NavItem => Boolean(i));
                                    if (sectionItems.length === 0) return null;
                                    return (
                                        <div key={section.title} className="space-y-0.5">
                                            <div className="px-2.5 pb-1 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                                                {section.title}
                                            </div>
                                            {sectionItems.map((item) => {
                                                const isWrappedGift = item.id === "stats" && wrappedUnopened;
                                                const Icon = isWrappedGift
                                                    ? Gift
                                                    : item.id === "system"
                                                      ? Users
                                                      : item.icon;
                                                const label = isWrappedGift
                                                    ? `${wrappedSeason.year} Wrapped`
                                                    : item.id === "system"
                                                      ? "People & Settings"
                                                      : item.id === "themes"
                                                        ? "Appearance"
                                                        : item.label;
                                                const active = isItemActive(item);
                                                return (
                                                    <Link
                                                        key={item.id}
                                                        to={item.path}
                                                        search={isWrappedGift ? { wrapped: "1" } : undefined}
                                                        aria-current={active ? "page" : undefined}
                                                        className={`group flex min-h-[38px] items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[13.5px] transition-all duration-150 active:scale-[0.98] ${
                                                            isWrappedGift
                                                                ? "sentinel-gift-unopened font-semibold"
                                                                : active
                                                                  ? "sentinel-nav-pill-active font-semibold"
                                                                  : "font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/80 hover:text-[var(--text-primary)]"
                                                        }`}
                                                    >
                                                        <Icon
                                                            className={`h-[17px] w-[17px] shrink-0 transition-colors ${
                                                                isWrappedGift || active
                                                                    ? "text-[var(--accent)]"
                                                                    : "text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
                                                            }`}
                                                        />
                                                        <span className="min-w-0 flex-1 truncate">
                                                            {label}
                                                        </span>
                                                        {item.id === "reader" && unreadFeedCount > 0 && (
                                                            <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--accent)]">
                                                                {unreadFeedCount > 99
                                                                    ? "99+"
                                                                    : unreadFeedCount}
                                                            </span>
                                                        )}
                                                    </Link>
                                                );
                                            })}
                                        </div>
                                    );
                                })}

                                {/* Collapsed Advanced Tools */}
                                {(secondaryItems.length > 0 || workspaces.length > 1) && (
                                    <div className="border-t border-[var(--border-subtle)]/55 pt-2.5">
                                        {secondaryItems.length > 0 && (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={toggleSystemNav}
                                                    className="flex min-h-[34px] w-full cursor-pointer items-center justify-between rounded-[10px] px-2.5 text-[12px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                >
                                                    <span>More &amp; Settings</span>
                                                    {systemNavExpanded || onSecondaryRoute ? (
                                                        <ChevronDown className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <ChevronRight className="h-3.5 w-3.5" />
                                                    )}
                                                </button>

                                                {(systemNavExpanded || onSecondaryRoute) && (
                                                    <div className="mt-1 space-y-2.5">
                                                        {[
                                                            {
                                                                label: "Home & Settings",
                                                                ids: [
                                                                    "appliances",
                                                                    "homekit",
                                                                    "system",
                                                                    "themes",
                                                                ],
                                                            },
                                                            {
                                                                label: "System",
                                                                ids: [
                                                                    "integrations",
                                                                    "activity",
                                                                    "ai-api",
                                                                    "trust",
                                                                    "runtime",
                                                                    "resources",
                                                                ],
                                                            },
                                                            {
                                                                label: "Personal",
                                                                ids: ["apps", "lab"],
                                                            },
                                                        ].map((grp) => {
                                                            const grpItems = secondaryItems.filter((i) =>
                                                                grp.ids.includes(i.id),
                                                            );
                                                            if (grpItems.length === 0) return null;
                                                            return (
                                                                <div key={grp.label} className="space-y-0.5">
                                                                    <div className="px-2.5 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]/75">
                                                                        {grp.label}
                                                                    </div>
                                                                    {grpItems.map((item) => {
                                                                        const Icon =
                                                                            item.id === "system"
                                                                                ? Users
                                                                                : item.icon;
                                                                        const label =
                                                                            item.id === "system"
                                                                                ? "People & Settings"
                                                                                : item.id === "themes"
                                                                                  ? "Appearance"
                                                                                  : item.label;
                                                                        const active = isItemActive(item);
                                                                        return (
                                                                            <Link
                                                                                key={item.id}
                                                                                to={item.path}
                                                                                className={`flex min-h-[34px] items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[12.5px] transition-colors ${
                                                                                    active
                                                                                        ? "sentinel-nav-pill-active font-semibold"
                                                                                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                                                }`}
                                                                            >
                                                                                <Icon className="h-3.5 w-3.5 shrink-0" />
                                                                                <span className="truncate">
                                                                                    {label}
                                                                                </span>
                                                                            </Link>
                                                                        );
                                                                    })}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </>
                                        )}

                                        {workspaces.length > 1 && (
                                            <div className="mt-3 border-t border-[var(--border-subtle)]/55 pt-2.5">
                                                <div className="mb-1 px-2.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                                                    Workspaces
                                                </div>
                                                <div className="space-y-0.5">
                                                    {workspaces.map((ws) => (
                                                        <Link
                                                            key={ws.id}
                                                            to="/"
                                                            search={{ ws: ws.slug }}
                                                            className="flex min-h-[34px] items-center truncate rounded-[10px] px-2.5 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                        >
                                                            {ws.name}
                                                        </Link>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </nav>

                    {/* Sidebar / Rail Footer */}
                    <div
                        className={`border-t border-[var(--border-subtle)]/70 ${
                            effectiveRail
                                ? "flex flex-col items-center gap-1 px-2.5 py-2.5"
                                : "space-y-2.5 px-3 py-3"
                        }`}
                    >
                        {effectiveRail ? (
                            <>
                                {canAccessSection("network") && (
                                    <button
                                        type="button"
                                        onClick={() => setGuestWifiOpen(true)}
                                        title="Guest Wi-Fi QR Pass"
                                        aria-label="Guest Wi-Fi QR Pass"
                                        className="flex h-9 w-full cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] active:scale-95"
                                    >
                                        <QrCode className="h-[18px] w-[18px]" />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={handleToggleKiosk}
                                    title={kioskMode ? "Exit Wall View" : "Wall-Tablet View"}
                                    aria-label={kioskMode ? "Exit Wall View" : "Enter Wall-Tablet View"}
                                    className={`flex h-9 w-full cursor-pointer items-center justify-center rounded-xl transition-colors active:scale-95 ${
                                        kioskMode
                                            ? "sentinel-nav-pill-active"
                                            : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {kioskMode ? (
                                        <Minimize2 className="h-[18px] w-[18px]" />
                                    ) : (
                                        <Maximize2 className="h-[18px] w-[18px]" />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setProfileOpen(true)}
                                    title={`${session.display_name || session.username} · Profile`}
                                    aria-label="Open profile"
                                    className="mt-0.5 flex h-10 w-full cursor-pointer items-center justify-center rounded-xl transition hover:bg-[var(--bg-hover)] active:scale-95"
                                >
                                    <UserAvatar
                                        username={session.username}
                                        displayName={session.display_name}
                                        avatarUrl={session.avatar_data_url}
                                        size="sm"
                                    />
                                </button>
                            </>
                        ) : (
                            <>
                                <div
                                    className={`grid gap-1.5 ${canAccessSection("network") ? "grid-cols-2" : "grid-cols-1"}`}
                                >
                                    {canAccessSection("network") && (
                                        <button
                                            type="button"
                                            onClick={() => setGuestWifiOpen(true)}
                                            className="flex h-8.5 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/50 px-2 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/45 hover:text-[var(--text-primary)] active:scale-95"
                                        >
                                            <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            <span className="truncate">Guest Wi-Fi</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={handleToggleKiosk}
                                        className="flex h-8.5 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/50 px-2 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/45 hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <Maximize2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        <span className="truncate">Wall View</span>
                                    </button>
                                </div>

                                <div className="relative flex w-full items-center justify-between gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => setProfileOpen(true)}
                                        title="Edit your profile, username & avatar"
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition hover:bg-[var(--bg-hover)]"
                                    >
                                        <UserAvatar
                                            username={session.username}
                                            displayName={session.display_name}
                                            avatarUrl={session.avatar_data_url}
                                            size="sm"
                                        />
                                        <div className="min-w-0 leading-tight">
                                            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                {session.display_name || session.username}
                                            </div>
                                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                                {session.role_name} · Profile
                                            </div>
                                        </div>
                                    </button>
                                    {canImpersonate && (
                                        <button
                                            type="button"
                                            onClick={() => setInspectMenuOpen((v) => !v)}
                                            title="Inspect Sentinel as another role"
                                            aria-label="Inspect as role"
                                            className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors ${
                                                isImpersonating || inspectMenuOpen
                                                    ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                            }`}
                                        >
                                            <Eye className="h-4 w-4" />
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={onLogout}
                                        title="Sign out"
                                        aria-label="Sign out"
                                        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <LogOut className="h-4 w-4" />
                                    </button>

                                    {inspectMenuOpen && canImpersonate && (
                                        <>
                                            <div
                                                className="fixed inset-0 z-40"
                                                onClick={() => setInspectMenuOpen(false)}
                                                aria-hidden="true"
                                            />
                                            <div className="sentinel-modal-in sentinel-elevated-panel absolute right-0 bottom-11 z-50 w-56 overflow-hidden rounded-2xl p-1.5">
                                                <div className="px-2.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                    Inspect as Role
                                                </div>
                                                <div className="space-y-0.5">
                                                    {availableRoles
                                                        .filter((r) => r.id !== session.real_role_id)
                                                        .map((r) => {
                                                            const active =
                                                                session.impersonating_role_id === r.id;
                                                            return (
                                                                <button
                                                                    key={r.id}
                                                                    type="button"
                                                                    disabled={isSwitchingRole}
                                                                    onClick={() => {
                                                                        setInspectMenuOpen(false);
                                                                        void impersonateRole(r.id);
                                                                    }}
                                                                    className={`flex min-h-[36px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px] transition ${
                                                                        active
                                                                            ? "sentinel-nav-pill-active font-semibold"
                                                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                                    }`}
                                                                >
                                                                    <span className="truncate">{r.name}</span>
                                                                    {active && (
                                                                        <Check className="h-3.5 w-3.5 shrink-0" />
                                                                    )}
                                                                </button>
                                                            );
                                                        })}
                                                    {isImpersonating && (
                                                        <button
                                                            type="button"
                                                            disabled={isSwitchingRole}
                                                            onClick={() => {
                                                                setInspectMenuOpen(false);
                                                                void impersonateRole(null);
                                                            }}
                                                            className="mt-1 flex min-h-[36px] w-full cursor-pointer items-center justify-center rounded-xl bg-[var(--accent)] px-2.5 py-1.5 text-[12.5px] font-semibold text-[var(--accent-fg)]"
                                                        >
                                                            Exit to {session.real_role_name}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                </aside>
            )}

            {/* Main Content Shell (transparent so glowing SVG background patterns shine through!) */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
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
                            {primaryItems.slice(0, 9).map((item) => {
                                const Icon = item.id === "system" ? Users : item.icon;
                                const active =
                                    item.id === "assistant"
                                        ? aiDockOpen || isItemActive(item)
                                        : isItemActive(item);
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
                        </nav>
                        <div className="flex shrink-0 items-center gap-1">
                            {pwa.updateReady && (
                                <button
                                    type="button"
                                    onClick={() => applyPwaUpdate()}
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
                    <div className="flex h-13 items-center justify-between gap-2 px-4">
                        <Link
                            to="/"
                            className="group flex min-w-0 items-center gap-2.5 text-[var(--text-primary)] no-underline"
                        >
                            <SentinelLogo size={24} />
                            <h1 className="truncate text-[18px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
                                {currentNav?.id === "launcher"
                                    ? householdName
                                    : (currentNav?.label ?? householdName)}
                            </h1>
                        </Link>
                        <div className="flex shrink-0 items-center gap-0.5">
                            {pwa.updateReady && (
                                <button
                                    type="button"
                                    onClick={() => applyPwaUpdate()}
                                    aria-label="Apply Sentinel update"
                                    title="Update ready — tap to reload"
                                    className="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)] transition active:scale-95"
                                >
                                    <RefreshCw className="h-[16px] w-[16px]" />
                                    <span className="absolute top-1.5 right-1.5 h-2 w-2 animate-pulse rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-canvas)]" />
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
                                    className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition active:scale-95 ${
                                        workspaceEditMode
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {workspaceEditMode ? (
                                        <Check className="h-[17px] w-[17px]" />
                                    ) : (
                                        <Pencil className="h-[16px] w-[16px]" />
                                    )}
                                </button>
                            )}
                            <Link
                                to="/reader"
                                aria-label="RSS Reader"
                                title={
                                    unreadFeedCount > 0
                                        ? `RSS Reader (${unreadFeedCount} unread)`
                                        : "RSS Reader"
                                }
                                className={`relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition active:scale-95 ${
                                    pathname === "/reader"
                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Rss className="h-[17px] w-[17px]" />
                                {unreadFeedCount > 0 && (
                                    <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-canvas)]" />
                                )}
                            </Link>
                            <button
                                type="button"
                                onClick={() => setNotificationsOpen(true)}
                                aria-label={
                                    unreadNotifCount > 0
                                        ? `Notifications (${unreadNotifCount} unread)`
                                        : "Notification Center"
                                }
                                className="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <Bell className="h-[18px] w-[18px]" />
                                {unreadNotifCount > 0 && (
                                    <span className="absolute top-1 right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[9px] font-bold text-[var(--accent-fg)] ring-2 ring-[var(--bg-canvas)]">
                                        {unreadNotifCount > 9 ? "9+" : unreadNotifCount}
                                    </span>
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={() => setPaletteOpen(true)}
                                aria-label="Search Sentinel"
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <Search className="h-[18px] w-[18px]" />
                            </button>
                            {canAccessSection("network") && (
                                <button
                                    type="button"
                                    onClick={() => setGuestWifiOpen(true)}
                                    aria-label="Guest Wi-Fi QR Pass"
                                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                >
                                    <QrCode className="h-[18px] w-[18px]" />
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => {
                                    setThemeMenuOpen(false);
                                    setWeatherOpen((o) => !o);
                                }}
                                aria-label={weatherConfigured ? "Local weather" : "Set home city"}
                                className="ml-0.5 flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/90 px-2.5 font-mono text-[12px] font-semibold text-[var(--text-primary)] active:scale-95"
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

                {/* Weather Popover */}
                {weatherOpen && (
                    <WeatherPillPopover
                        onClose={() => setWeatherOpen(false)}
                        rightRailDesktop={!showTopNavBar && headerStyle !== "minimal"}
                    />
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
                                onClick={() => wsClient.reconnectNow()}
                                className="cursor-pointer rounded-lg border border-[var(--status-warn)]/40 bg-[var(--bg-surface)]/60 px-3 py-1.5 text-xs font-medium text-[var(--status-warn)] hover:bg-[var(--bg-surface)]"
                            >
                                Reconnect
                            </button>
                        </div>
                    </div>
                )}

                <RoleInspectionBanner hasDesktopRightRail={!showTopNavBar && headerStyle !== "minimal"} />
                <PwaBanners hasDesktopRightRail={!showTopNavBar && headerStyle !== "minimal"} />

                <main
                    ref={mainRef}
                    data-skin-slot="main"
                    className={`relative min-h-0 min-w-0 flex-1 overflow-x-hidden ${
                        isRadarRoute
                            ? "flex flex-col overflow-hidden p-0"
                            : isAssistantRoute
                              ? `flex flex-col overflow-hidden px-0 pt-0 ${
                                    keyboardOpen
                                        ? "pb-1"
                                        : "pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))]"
                                } md:px-6 md:pt-3 ${showDesktopDock ? "md:pb-24" : "md:pb-4"}`
                              : `overflow-y-auto overscroll-y-contain px-4 pt-3 ${
                                    keyboardOpen ? "pb-6" : "pb-28"
                                } sm:px-6 md:pt-4 ${showDesktopDock ? "md:pb-24" : "md:pb-8"}`
                    } ${
                        isRadarRoute
                            ? ""
                            : !showTopNavBar && headerStyle !== "minimal"
                              ? "md:pr-[4.75rem] lg:pl-7 lg:pr-[5rem]"
                              : "lg:px-8"
                    }`}
                >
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
                                    {ptr.refreshing
                                        ? "Refreshing…"
                                        : ptr.armed
                                          ? "Release to sync"
                                          : "Pull to sync"}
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

                    <div
                        data-skin-slot="main-inner"
                        className={
                            isRadarRoute
                                ? "flex h-full min-h-0 min-w-0 w-full flex-1 flex-col"
                                : `mx-auto min-w-0 w-full max-w-[1600px] ${
                                      isAssistantRoute ? "flex min-h-0 flex-1 flex-col" : ""
                                  }`
                        }
                    >
                        {children}
                    </div>
                </main>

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
                        isAssistantRoute={isAssistantRoute}
                        connectedToSidebar={showSidebar}
                        isRightSidebar={isRightSidebar}
                        updateReady={pwa.updateReady}
                        onApplyUpdate={() => applyPwaUpdate()}
                    />
                )}

                {/* Floating Persistent Desktop AI Chat Window */}
                {showDesktopAiFooter && (
                    <DesktopAiChatWindow pathname={pathname} sidebarOffsetClass={aiWindowOffsetClass} />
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

                            <span
                                className="my-0.5 h-px w-5 bg-[var(--border-subtle)]/80"
                                aria-hidden="true"
                            />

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

                            <span
                                className="my-0.5 h-px w-5 bg-[var(--border-subtle)]/80"
                                aria-hidden="true"
                            />

                            {/* Sentinel AI (⌘J) */}
                            {canAccessPath("/assistant") && (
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

                            {/* Search (⌘K) */}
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
                                    onClick={() =>
                                        void navigate({
                                            to: "/stats",
                                            search: { wrapped: "1" },
                                        })
                                    }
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
                                title={`Theme: ${activeTheme.name}`}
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
                            {pwa.updateReady && (
                                <button
                                    type="button"
                                    onClick={() => applyPwaUpdate()}
                                    title="Sentinel update ready — click to reload"
                                    aria-label="Apply Sentinel update"
                                    className="relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                                >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                    <span className="absolute top-1 right-1 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                                </button>
                            )}

                            {/* Install PWA */}
                            {!pwa.isStandalone && (
                                <button
                                    type="button"
                                    onClick={() => void handleInstallApp()}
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
                            {primaryItems.slice(0, 9).map((item) => {
                                const Icon = item.id === "system" ? Users : item.icon;
                                const active = isItemActive(item);
                                return (
                                    <Link
                                        key={item.id}
                                        to={item.path}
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
                            <span className="mx-1 h-7 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
                            <button
                                type="button"
                                onClick={() => setPaletteOpen(true)}
                                title="Search (⌘K)"
                                className="flex flex-col items-center gap-0.5 rounded-xl px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] transition hover:-translate-y-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <Search className="h-4.5 w-4.5" />
                                <span className="leading-none">Search</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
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
            </div>

            {/* Mobile Floating Glass Dock + Swipe-Down Bottom Sheet */}
            <MobileNavSheet
                pathname={pathname}
                open={mobileMenuOpen}
                onOpenChange={setMobileMenuOpen}
                keyboardOpen={keyboardOpen}
                onScrollToTop={scrollMainToTop}
                session={session}
                secondaryItems={secondaryItems}
                showInstallButton={!pwa.isStandalone}
                onOpenSearch={() => setPaletteOpen(true)}
                onOpenGuestWifi={() => setGuestWifiOpen(true)}
                onToggleWallView={handleToggleKiosk}
                onInstallApp={() => void handleInstallApp()}
                onOpenProfile={() => setProfileOpen(true)}
                onLogout={onLogout}
            />

            <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
            <NotificationCenterDrawer
                open={notificationsOpen}
                onClose={() => setNotificationsOpen(false)}
                onOpenDailyBrief={() => setDailyBriefOpen(true)}
            />
            <DailyBriefModal open={dailyBriefOpen} onClose={() => setDailyBriefOpen(false)} />
            <OnboardingWizard
                open={showFirstRunWizard}
                onOpenChange={(open) => {
                    if (!open) setOnboardingDismissed(true);
                }}
                onNavigate={(path) => {
                    void navigate({ to: path });
                }}
            />
            <ToastViewport />
            <PwaInstallSheet open={installSheetOpen} onOpenChange={setInstallSheetOpen} />
            <GuestWifiPassModal open={guestWifiOpen} onOpenChange={setGuestWifiOpen} />
            <ProfileEditorModal
                open={profileOpen}
                onOpenChange={setProfileOpen}
                title="My Account"
                allowDeviceSecurity
                initialUsername={session.username}
                initialDisplayName={session.display_name}
                initialAvatarUrl={session.avatar_data_url}
                onSave={updateMyProfile}
            />
            {kioskMode && (
                <WallDashboardOverlay
                    onExit={handleToggleKiosk}
                    onNavigate={(path) => {
                        handleToggleKiosk();
                        void navigate({ to: path });
                    }}
                />
            )}
            <ShortcutsModal
                open={shortcutsOpen}
                onOpenChange={setShortcutsOpen}
                overrides={overrides}
                onUpdateOverrides={(next) => saveShortcutsMut.mutate(next)}
            />
        </div>
    );
}
