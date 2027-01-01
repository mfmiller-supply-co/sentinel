import {
    Suspense,
    lazy,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { shellApi } from "../api/shellApi";
import type { AuthSessionInfo, DeviceCommandWsMessage } from "../api/typesCore";
import type { SentinelWsClient, WsStatusSnapshot } from "../api/wsClient";
import { useSession } from "../auth/useSession";
import { useEdgeSwipeBack } from "../hooks/useEdgeSwipeBack";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import { useVisualViewportKeyboard } from "../hooks/useVisualViewportKeyboard";
import { formatShortcutParts, resolveShortcutKey, type ShortcutOverrides } from "../hotkeys/registry";
import { getVisibleNavItems, recordRecentDestination, type NavItem } from "../navigation/registry";
import { formatRouteLabel, getLocalDeviceIdentity } from "../pwa/deviceIdentity";
import { hydrateMobilePrefsFromServer, useMobilePrefs } from "../pwa/mobilePreferences";
import { applyPwaUpdate, promptNativeInstall, usePwa } from "../pwa/usePwa";
import { useAiDockStore } from "../store/aiDockStore";
import { useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";
import { useUiStore } from "../store/uiStore";
import { useTheme } from "../theme/useTheme";
import { describePageAiContext } from "./DesktopAiFooterBar";
import { MobileNavSheet } from "./MobileNavSheet";
import { PwaBanners } from "./PwaShellStatus";
import { ToastViewport } from "./ToastViewport";
import { ShellCommandRailAndDocks } from "./shell/ShellCommandRailAndDocks";
import { ShellGestureOverlays, ShellHeaderAndPopovers } from "./shell/ShellHeaderAndPopovers";
import { ShellSidebar } from "./shell/ShellSidebar";
import {
    RAIL_NAV_IDS,
    TOPBAR_PRIMARY_IDS,
    TOPBAR_PRIMARY_ID_SET,
    groupNavItems,
    useLiveClock,
} from "./shell/navConstants";

const CommandPalette = lazy(() => import("./CommandPalette").then((m) => ({ default: m.CommandPalette })));
const DesktopAiChatWindow = lazy(() =>
    import("./DesktopAiChatDock").then((m) => ({ default: m.DesktopAiChatWindow })),
);
const DailyBriefModal = lazy(() => import("./DailyBriefModal").then((m) => ({ default: m.DailyBriefModal })));
const GuestWifiPassModal = lazy(() =>
    import("./GuestWifiCard").then((m) => ({ default: m.GuestWifiPassModal })),
);
const NotificationCenterDrawer = lazy(() =>
    import("./NotificationCenterDrawer").then((m) => ({ default: m.NotificationCenterDrawer })),
);
const OnboardingWizard = lazy(() =>
    import("./OnboardingWizard").then((m) => ({ default: m.OnboardingWizard })),
);
const ProfileEditorModal = lazy(() =>
    import("./ProfileEditorModal").then((m) => ({ default: m.ProfileEditorModal })),
);
const PwaInstallSheet = lazy(() => import("./PwaManager").then((m) => ({ default: m.PwaInstallSheet })));
const RoleInspectionBanner = lazy(() =>
    import("./RoleInspectionBanner").then((m) => ({ default: m.RoleInspectionBanner })),
);
const ShortcutsModal = lazy(() => import("./ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })));
const WallDashboardOverlay = lazy(() =>
    import("./WallDashboardOverlay").then((m) => ({ default: m.WallDashboardOverlay })),
);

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
        queryKey: ["feeds"] as const,
        queryFn: shellApi.listFeeds,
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
        queryFn: () => shellApi.getPreference("household_profile"),
        staleTime: 10 * 60_000,
        retry: false,
    });
    const { data: onboardingPref, isFetched: onboardingPrefLoaded } = useQuery({
        queryKey: ["preference", "onboarding_completed"],
        queryFn: () => shellApi.getPreference("onboarding_completed"),
        staleTime: 10 * 60_000,
        retry: false,
    });
    const { data: existingIntegrations, isFetched: integrationsLoaded } = useQuery({
        queryKey: ["integrations"],
        queryFn: shellApi.listIntegrations,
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
        queryFn: shellApi.listRoles,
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
    const rawPathname = useRouterState({ select: (s) => s.location.pathname });
    const pathname = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, "") : rawPathname || "/";

    // Close transient navigation sheets/popovers on any route change (including browser
    // back/forward, iOS edge swipe-back, push deep links, and command palette jumps) so
    // the "More" tab or a header popover can never remain stuck active after navigation.
    const [lastNavPathname, setLastNavPathname] = useState(pathname);
    if (lastNavPathname !== pathname) {
        setLastNavPathname(pathname);
        if (weatherOpen) setWeatherOpen(false);
        if (themeMenuOpen) setThemeMenuOpen(false);
        if (inspectMenuOpen) setInspectMenuOpen(false);
    }
    useEffect(() => {
        if (pathname && useUiStore.getState().mobileMenuOpen) {
            useUiStore.getState().setMobileMenuOpen(false);
        }
    }, [pathname]);

    useLayoutEffect(() => {
        useAppContextStore.getState().syncRoute(pathname, describePageAiContext(pathname).label);
    }, [pathname]);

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
        queryFn: () => shellApi.getPreference("shortcuts") as Promise<{ overrides?: ShortcutOverrides }>,
        staleTime: 60_000,
    });
    const overrides: ShortcutOverrides = shortcutsPref?.overrides ?? {};

    const saveShortcutsMut = useMutation({
        mutationFn: (next: ShortcutOverrides) =>
            shellApi.putPreference("shortcuts", { schema_version: 1, overrides: next }),
        onSuccess: (_data, next) => {
            queryClient.setQueryData(["preference", "shortcuts", session.user_id], {
                schema_version: 1,
                overrides: next,
            });
        },
    });

    const { data: workspaces = [] } = useQuery({
        queryKey: ["workspaces"] as const,
        queryFn: shellApi.listWorkspaces,
        staleTime: 30_000,
    });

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

    const { navItems, railItems, topbarPrimaryItems, topbarMoreGroups, secondaryItems } = useMemo(() => {
        const topLevel = items.filter((i) => !i.isSubRoute);
        const rail = RAIL_NAV_IDS.map((id) => topLevel.find((i) => i.id === id)).filter((i): i is NavItem =>
            Boolean(i),
        );
        const topbarPrimary = TOPBAR_PRIMARY_IDS.map((id) => topLevel.find((i) => i.id === id)).filter(
            (i): i is NavItem => Boolean(i),
        );
        const moreGroups = groupNavItems(topLevel, TOPBAR_PRIMARY_ID_SET);
        const secondary = topLevel.filter((i) => i.group === "system_admin" && i.id !== "system");
        return {
            navItems: topLevel,
            railItems: rail,
            topbarPrimaryItems: topbarPrimary,
            topbarMoreGroups: moreGroups,
            secondaryItems: secondary,
        };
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
    const aiPaneWidth = useAiDockStore((s) => s.paneWidth);
    const toggleAiDock = useAiDockStore((s) => s.toggleChat);
    const [aiPaneLoaded, setAiPaneLoaded] = useState(aiDockOpen);
    if (aiDockOpen && !aiPaneLoaded) {
        setAiPaneLoaded(true);
    }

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

    const isItemActive = (item: NavItem) => {
        if (item.path === "/") return pathname === "/";
        if (item.path === "/house") {
            return (
                pathname === "/house" ||
                (pathname.startsWith("/house/") && !pathname.startsWith("/house/twin"))
            );
        }
        return pathname === item.path || pathname.startsWith(`${item.path}/`);
    };

    const isAssistantRoute = pathname === "/assistant" || pathname.startsWith("/assistant/");
    const isRadarRoute =
        pathname === "/radar" ||
        pathname.startsWith("/radar/") ||
        pathname === "/house/twin" ||
        pathname.startsWith("/house/twin/");
    const mainRef = useRef<HTMLElement | null>(null);
    const mobilePrefs = useMobilePrefs();
    const { keyboardOpen, viewportHeight, viewportOffsetTop } = useVisualViewportKeyboard();

    // Mark document as full-screen native chat on /assistant so iOS locks html/body/#root to visualViewport
    useEffect(() => {
        if (typeof document === "undefined") return;
        const root = document.documentElement;
        if (isAssistantRoute) {
            root.dataset.chatFullscreen = "true";
        } else {
            delete root.dataset.chatFullscreen;
        }
        return () => {
            delete root.dataset.chatFullscreen;
        };
    }, [isAssistantRoute]);

    // Prevent iOS Safari / PWA from panning the layout viewport under the status bar while typing in chat
    useEffect(() => {
        if (!isAssistantRoute || !keyboardOpen || typeof window === "undefined") return;
        const resetScroll = () => {
            if (window.scrollY !== 0 || window.scrollX !== 0) {
                window.scrollTo(0, 0);
            }
        };
        resetScroll();
        const t1 = window.setTimeout(resetScroll, 60);
        const t2 = window.setTimeout(resetScroll, 180);
        const t3 = window.setTimeout(resetScroll, 360);
        const vv = window.visualViewport;
        vv?.addEventListener("scroll", resetScroll);
        vv?.addEventListener("resize", resetScroll);
        return () => {
            window.clearTimeout(t1);
            window.clearTimeout(t2);
            window.clearTimeout(t3);
            vv?.removeEventListener("scroll", resetScroll);
            vv?.removeEventListener("resize", resetScroll);
        };
    }, [isAssistantRoute, keyboardOpen]);

    // Hydrate user's saved mobile preferences (custom dock tabs, haptics, gestures) from server
    const { data: mobilePrefsServer } = useQuery({
        queryKey: ["preference", "mobile_experience", session.user_id],
        queryFn: () => shellApi.getPreference("mobile_experience"),
        staleTime: 10 * 60_000,
        retry: false,
    });
    const { data: notifFeed } = useQuery({
        queryKey: ["notifications"],
        queryFn: () => shellApi.listNotifications(50),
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
    const canAccessAssistant = canAccessPath("/assistant");
    const canAccessNetwork = canAccessSection("network");
    const showDesktopAiFooter = !kioskMode && !showDesktopDock && canAccessAssistant;
    const showLcdMarquee = headerStyle === "lcd-marquee" || activeSkin.layout.showTicker;
    const desktopAiShortcutLabel = formatShortcutParts(resolveShortcutKey("assistant.open", overrides)).join(
        "",
    );
    const aiWindowOffsetClass =
        showSidebar && !isRightSidebar ? (effectiveRail ? "left-[96px]" : "left-[276px]") : "left-4";

    return (
        <div
            data-skin-slot="shell"
            style={
                {
                    ...(isAssistantRoute && keyboardOpen && viewportHeight > 0
                        ? {
                              position: "fixed",
                              top: `${viewportOffsetTop}px`,
                              left: 0,
                              right: 0,
                              height: `${viewportHeight}px`,
                              zIndex: 62,
                          }
                        : {}),
                    "--ai-pane-offset":
                        aiDockOpen && showDesktopAiFooter && !isAssistantRoute ? `${aiPaneWidth}px` : "0px",
                } as React.CSSProperties
            }
            className={`flex h-[var(--app-height)] w-full overflow-hidden bg-transparent text-[var(--text-primary)] ${
                isRightSidebar ? "md:flex-row-reverse" : ""
            }`}
        >
            {/* Solid top plate for iOS 26 standalone PWAs — signals WebKit to disable its progressive top-edge fade mask */}
            {!kioskMode && <div className="ios-pwa-top-plate md:hidden" aria-hidden="true" />}

            {/* Tablet & Desktop Sidebar / Touch Rail (hidden on topbar / dock-bottom / compact-strip skins, and hidden on full-screen native chat) */}
            {showSidebar && !isAssistantRoute && (
                <ShellSidebar
                    session={session}
                    householdName={householdName}
                    isRightSidebar={isRightSidebar}
                    effectiveRail={effectiveRail}
                    kioskMode={kioskMode}
                    showDesktopAiFooter={showDesktopAiFooter}
                    canAccessAssistant={canAccessAssistant}
                    canAccessNetwork={canAccessNetwork}
                    canImpersonate={canImpersonate}
                    isImpersonating={isImpersonating}
                    isSwitchingRole={isSwitchingRole}
                    availableRoles={availableRoles}
                    inspectMenuOpen={inspectMenuOpen}
                    setInspectMenuOpen={setInspectMenuOpen}
                    impersonateRole={impersonateRole}
                    aiDockOpen={aiDockOpen}
                    isAssistantRoute={isAssistantRoute}
                    toggleAiDock={toggleAiDock}
                    overrides={overrides}
                    items={items}
                    railItems={railItems}
                    secondaryItems={secondaryItems}
                    workspaces={workspaces}
                    unreadFeedCount={unreadFeedCount}
                    wrappedUnopened={wrappedUnopened}
                    wrappedYear={wrappedSeason.year}
                    systemNavExpanded={systemNavExpanded}
                    onSecondaryRoute={onSecondaryRoute}
                    toggleSystemNav={toggleSystemNav}
                    setSidebarRail={setSidebarRail}
                    setPaletteOpen={setPaletteOpen}
                    setGuestWifiOpen={setGuestWifiOpen}
                    setProfileOpen={setProfileOpen}
                    handleToggleKiosk={handleToggleKiosk}
                    isItemActive={isItemActive}
                    onLogout={onLogout}
                />
            )}

            {/* Main Content Shell (transparent so glowing SVG background patterns shine through!) */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
                    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                        {!isAssistantRoute && (
                            <ShellHeaderAndPopovers
                                session={session}
                                householdName={householdName}
                                pathname={pathname}
                                kioskMode={kioskMode}
                                showLcdMarquee={Boolean(showLcdMarquee)}
                                showTopNavBar={showTopNavBar}
                                headerStyle={headerStyle}
                                showDesktopAiFooter={showDesktopAiFooter}
                                activeSkin={activeSkin}
                                allSkins={allSkins}
                                activeTheme={activeTheme}
                                allThemes={allThemes}
                                appearance={appearance}
                                selectSkin={selectSkin}
                                selectTheme={selectTheme}
                                currentNav={currentNav}
                                primaryItems={topbarPrimaryItems}
                                moreGroups={topbarMoreGroups}
                                isItemActive={isItemActive}
                                aiDockOpen={aiDockOpen}
                                toggleAiDock={toggleAiDock}
                                wsStatus={wsStatus}
                                showWsBanner={showWsBanner}
                                onReconnectWs={() => wsClient.reconnectNow()}
                                clockText={clockText}
                                weatherConfigured={weatherConfigured}
                                weatherData={weatherData}
                                weatherLoc={weatherLoc}
                                WeatherIcon={WeatherIcon}
                                weatherOpen={weatherOpen}
                                setWeatherOpen={setWeatherOpen}
                                themeMenuOpen={themeMenuOpen}
                                setThemeMenuOpen={setThemeMenuOpen}
                                updateReady={pwa.updateReady}
                                onApplyUpdate={() => applyPwaUpdate()}
                                overrides={overrides}
                                unreadNotifCount={unreadNotifCount}
                                workspaceEditMode={workspaceEditMode}
                                toggleWorkspaceEditMode={toggleWorkspaceEditMode}
                                setPaletteOpen={setPaletteOpen}
                                setNotificationsOpen={setNotificationsOpen}
                                setProfileOpen={setProfileOpen}
                            />
                        )}

                        {isImpersonating && canImpersonate && (
                            <Suspense fallback={null}>
                                <RoleInspectionBanner
                                    hasDesktopRightRail={!showTopNavBar && headerStyle !== "minimal"}
                                />
                            </Suspense>
                        )}
                        <PwaBanners hasDesktopRightRail={!showTopNavBar && headerStyle !== "minimal"} />

                        <main
                            ref={mainRef}
                            data-skin-slot="main"
                            className={`relative min-h-0 min-w-0 flex-1 overflow-x-hidden ${
                                isRadarRoute || isAssistantRoute
                                    ? "flex flex-col overflow-hidden p-0"
                                    : `overflow-y-auto overscroll-y-contain px-4 pt-3 ${
                                          keyboardOpen ? "pb-6" : "pb-28"
                                      } sm:px-6 md:pt-4 ${
                                          showDesktopDock
                                              ? "md:pb-28"
                                              : showDesktopAiFooter
                                                ? "md:pb-20"
                                                : "md:pb-8"
                                      }`
                            } ${
                                isRadarRoute || isAssistantRoute
                                    ? ""
                                    : !showTopNavBar && headerStyle !== "minimal"
                                      ? "md:pr-[4.75rem] lg:pl-7 lg:pr-[5rem]"
                                      : "lg:px-8"
                            }`}
                        >
                            <ShellGestureOverlays ptr={ptr} edgeBack={edgeBack} />

                            <div
                                data-skin-slot="main-inner"
                                data-full-bleed={isRadarRoute || isAssistantRoute ? "true" : undefined}
                                className={
                                    isRadarRoute || isAssistantRoute
                                        ? "flex h-full min-h-0 min-w-0 w-full flex-1 flex-col"
                                        : "mx-auto min-w-0 w-full max-w-[1600px]"
                                }
                            >
                                {children}
                            </div>
                        </main>

                        {/* Subtle Desktop Bottom Fade-Out Scrim behind the footer so scrolling cards vanish cleanly */}
                        {!isRadarRoute &&
                            !isAssistantRoute &&
                            (showDesktopAiFooter || (showDesktopDock && !kioskMode)) && (
                                <div
                                    aria-hidden="true"
                                    className={`sentinel-desktop-footer-fade pointer-events-none absolute inset-x-0 bottom-0 z-10 hidden md:block ${
                                        showDesktopAiFooter ? "h-[96px]" : "h-24"
                                    }`}
                                />
                            )}
                    </div>

                    {/* Core Desktop Sentinel AI Side Pane (true side-by-side split on xl+, docked drawer on md–lg) */}
                    {canAccessAssistant && !kioskMode && !isAssistantRoute && aiPaneLoaded && (
                        <Suspense fallback={null}>
                            <DesktopAiChatWindow pathname={pathname} />
                        </Suspense>
                    )}
                </div>

                {!isAssistantRoute && (
                    <ShellCommandRailAndDocks
                        session={session}
                        pathname={pathname}
                        kioskMode={kioskMode}
                        showDesktopAiFooter={showDesktopAiFooter}
                        showSidebar={showSidebar}
                        isRightSidebar={isRightSidebar}
                        isAssistantRoute={isAssistantRoute}
                        desktopAiShortcutLabel={desktopAiShortcutLabel}
                        overrides={overrides}
                        aiWindowOffsetClass={aiWindowOffsetClass}
                        updateReady={pwa.updateReady}
                        isStandalone={pwa.isStandalone}
                        onApplyUpdate={() => applyPwaUpdate()}
                        onInstallApp={() => void handleInstallApp()}
                        showTopNavBar={showTopNavBar}
                        headerStyle={headerStyle}
                        showDesktopDock={showDesktopDock}
                        wsStatus={wsStatus}
                        wsTone={wsTone}
                        clockText={clockText}
                        weatherOpen={weatherOpen}
                        setWeatherOpen={setWeatherOpen}
                        themeMenuOpen={themeMenuOpen}
                        setThemeMenuOpen={setThemeMenuOpen}
                        weatherConfigured={weatherConfigured}
                        weatherData={weatherData}
                        weatherLoc={weatherLoc}
                        WeatherIcon={WeatherIcon}
                        canAccessAssistant={canAccessAssistant}
                        aiDockOpen={aiDockOpen}
                        toggleAiDock={toggleAiDock}
                        notificationsOpen={notificationsOpen}
                        setNotificationsOpen={setNotificationsOpen}
                        unreadNotifCount={unreadNotifCount}
                        setPaletteOpen={setPaletteOpen}
                        wrappedSeason={wrappedSeason}
                        wrappedUnopened={wrappedUnopened}
                        onOpenWrapped={() =>
                            void navigate({
                                to: "/stats",
                                search: { wrapped: "1" },
                            })
                        }
                        setGuestWifiOpen={setGuestWifiOpen}
                        activeThemeName={activeTheme.name}
                        handleToggleKiosk={handleToggleKiosk}
                        setShortcutsOpen={setShortcutsOpen}
                        primaryItems={topbarPrimaryItems}
                        moreGroups={topbarMoreGroups}
                        isItemActive={isItemActive}
                        setProfileOpen={setProfileOpen}
                    />
                )}
            </div>

            {/* Mobile Floating Glass Dock + Swipe-Down Bottom Sheet (hidden in full-screen native chat) */}
            {!isAssistantRoute && (
                <MobileNavSheet
                    pathname={pathname}
                    open={mobileMenuOpen}
                    onOpenChange={setMobileMenuOpen}
                    keyboardOpen={keyboardOpen}
                    onScrollToTop={scrollMainToTop}
                    session={session}
                    navItems={navItems}
                    showInstallButton={!pwa.isStandalone}
                    onOpenSearch={() => setPaletteOpen(true)}
                    onOpenGuestWifi={() => setGuestWifiOpen(true)}
                    onToggleWallView={handleToggleKiosk}
                    onInstallApp={() => void handleInstallApp()}
                    onOpenProfile={() => setProfileOpen(true)}
                    onLogout={onLogout}
                />
            )}

            <ToastViewport />
            {installSheetOpen && (
                <Suspense fallback={null}>
                    <PwaInstallSheet open={installSheetOpen} onOpenChange={setInstallSheetOpen} />
                </Suspense>
            )}
            {paletteOpen && (
                <Suspense fallback={null}>
                    <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
                </Suspense>
            )}
            {notificationsOpen && (
                <Suspense fallback={null}>
                    <NotificationCenterDrawer
                        open={notificationsOpen}
                        onClose={() => setNotificationsOpen(false)}
                        onOpenDailyBrief={() => setDailyBriefOpen(true)}
                    />
                </Suspense>
            )}
            {dailyBriefOpen && (
                <Suspense fallback={null}>
                    <DailyBriefModal open={dailyBriefOpen} onClose={() => setDailyBriefOpen(false)} />
                </Suspense>
            )}
            {showFirstRunWizard && (
                <Suspense fallback={null}>
                    <OnboardingWizard
                        open={showFirstRunWizard}
                        onOpenChange={(open) => {
                            if (!open) setOnboardingDismissed(true);
                        }}
                        onNavigate={(path) => {
                            void navigate({ to: path });
                        }}
                    />
                </Suspense>
            )}
            {guestWifiOpen && (
                <Suspense fallback={null}>
                    <GuestWifiPassModal open={guestWifiOpen} onOpenChange={setGuestWifiOpen} />
                </Suspense>
            )}
            {profileOpen && (
                <Suspense fallback={null}>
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
                </Suspense>
            )}
            {kioskMode && (
                <Suspense fallback={null}>
                    <WallDashboardOverlay
                        onExit={handleToggleKiosk}
                        onNavigate={(path) => {
                            handleToggleKiosk();
                            void navigate({ to: path });
                        }}
                    />
                </Suspense>
            )}
            {shortcutsOpen && (
                <Suspense fallback={null}>
                    <ShortcutsModal
                        open={shortcutsOpen}
                        onOpenChange={setShortcutsOpen}
                        overrides={overrides}
                        onUpdateOverrides={(next) => saveShortcutsMut.mutate(next)}
                    />
                </Suspense>
            )}
        </div>
    );
}
