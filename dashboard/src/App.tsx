import {
    Component,
    Suspense,
    lazy,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentType,
    type ErrorInfo,
    type ReactNode,
} from "react";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
    Outlet,
    RouterProvider,
    createRootRoute,
    createRoute,
    createRouter,
    useRouterState,
} from "@tanstack/react-router";
import { setCsrfToken } from "./api/http";
import { shellApi } from "./api/shellApi";
import type { AuthSessionInfo } from "./api/typesCore";
import { SentinelWsClient } from "./api/wsClient";
import { SessionProvider, routeRequirement, useSession } from "./auth/useSession";
import { AppShell } from "./components/AppShell";
import { PwaUpdateOverlay } from "./components/PwaShellStatus";
import { BootLoadingScreen, ErrorSurface, NotFoundScreen, RouteSkeleton } from "./components/StateScreens";
import {
    attachQueryVaultPersistence,
    clearQueryCacheVault,
    hydrateQueryClientFromVault,
} from "./pwa/queryCacheVault";
import { isStaleChunkError, recoverFromStaleChunk } from "./pwa/chunkRecovery";
import { usePwa } from "./pwa/usePwa";
import { ThemeProvider } from "./theme/useTheme";

if (typeof window !== "undefined") {
    window.addEventListener("vite:preloadError", (event) => {
        event.preventDefault();
        recoverFromStaleChunk();
    });
}

function lazyRoute<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
    return lazy(() =>
        loader().catch((err) => {
            if (isStaleChunkError(err) && recoverFromStaleChunk()) {
                return new Promise<{ default: T }>(() => {});
            }
            throw err;
        }),
    );
}

const RestrictedAccessScreen = lazyRoute(() =>
    import("./components/RoleInspectionBanner").then((m) => ({ default: m.RestrictedAccessScreen })),
);

// Route-level code splitting with automatic stale-chunk recovery across deploys
const AuthPage = lazyRoute(() => import("./pages/AuthPage").then((m) => ({ default: m.AuthPage })));
const WorkspacePage = lazyRoute(() =>
    import("./pages/WorkspacePage").then((m) => ({ default: m.WorkspacePage })),
);
const LauncherAppsPage = lazyRoute(() =>
    import("./pages/LauncherAppsPage").then((m) => ({ default: m.LauncherAppsPage })),
);
const AssistantPage = lazyRoute(() =>
    import("./pages/AssistantPage").then((m) => ({ default: m.AssistantPage })),
);
const ReaderPage = lazyRoute(() => import("./pages/ReaderPage").then((m) => ({ default: m.ReaderPage })));
const RunbookPage = lazyRoute(() => import("./pages/RunbookPage").then((m) => ({ default: m.RunbookPage })));
const TelemetryPage = lazyRoute(() =>
    import("./pages/TelemetryPage").then((m) => ({ default: m.TelemetryPage })),
);
const ThemesPage = lazyRoute(() => import("./pages/ThemesPage").then((m) => ({ default: m.ThemesPage })));
const OverviewPage = lazyRoute(() =>
    import("./pages/OverviewPage").then((m) => ({ default: m.OverviewPage })),
);
const ResourcesPage = lazyRoute(() =>
    import("./pages/ResourcesPage").then((m) => ({ default: m.ResourcesPage })),
);
const ResourceDetailPage = lazyRoute(() =>
    import("./pages/ResourceDetailPage").then((m) => ({ default: m.ResourceDetailPage })),
);
const SpacesPage = lazyRoute(() => import("./pages/SpacesPage").then((m) => ({ default: m.SpacesPage })));
const SecurityPage = lazyRoute(() =>
    import("./pages/SecurityPage").then((m) => ({ default: m.SecurityPage })),
);
const ClimatePage = lazyRoute(() => import("./pages/ClimatePage").then((m) => ({ default: m.ClimatePage })));
const WeatherPage = lazyRoute(() => import("./pages/WeatherPage").then((m) => ({ default: m.WeatherPage })));
const RadarPage = lazyRoute(() => import("./pages/RadarPage").then((m) => ({ default: m.RadarPage })));
const LightsPage = lazyRoute(() => import("./pages/LightsPage").then((m) => ({ default: m.LightsPage })));
const AppliancesPage = lazyRoute(() =>
    import("./pages/AppliancesPage").then((m) => ({ default: m.AppliancesPage })),
);
const NetworkPage = lazyRoute(() => import("./pages/NetworkPage").then((m) => ({ default: m.NetworkPage })));
const ActivityPage = lazyRoute(() =>
    import("./pages/ActivityPage").then((m) => ({ default: m.ActivityPage })),
);
const IntegrationsPage = lazyRoute(() =>
    import("./pages/IntegrationsPage").then((m) => ({ default: m.IntegrationsPage })),
);
const HomeKitPage = lazyRoute(() => import("./pages/HomeKitPage").then((m) => ({ default: m.HomeKitPage })));
const AutomationsPage = lazyRoute(() =>
    import("./pages/AutomationsPage").then((m) => ({ default: m.AutomationsPage })),
);
const RuntimePage = lazyRoute(() => import("./pages/RuntimePage").then((m) => ({ default: m.RuntimePage })));
const TrustPage = lazyRoute(() => import("./pages/TrustPage").then((m) => ({ default: m.TrustPage })));
const AiApiPage = lazyRoute(() => import("./pages/AiApiPage").then((m) => ({ default: m.AiApiPage })));
const SystemPage = lazyRoute(() => import("./pages/SystemPage").then((m) => ({ default: m.SystemPage })));
const LabPage = lazyRoute(() => import("./pages/LabPage").then((m) => ({ default: m.LabPage })));
const GuestPortalPage = lazyRoute(() =>
    import("./pages/GuestPortalPage").then((m) => ({ default: m.GuestPortalPage })),
);
const StatusBoardPage = lazyRoute(() =>
    import("./pages/StatusBoardPage").then((m) => ({ default: m.StatusBoardPage })),
);
const TvCanvasPage = lazyRoute(() =>
    import("./pages/TvCanvasPage").then((m) => ({ default: m.TvCanvasPage })),
);
const TvCompanionAppPage = lazyRoute(() =>
    import("./pages/TvCompanionAppPage").then((m) => ({ default: m.TvCompanionAppPage })),
);
const EnrollDevicePage = lazyRoute(() =>
    import("./pages/EnrollDevicePage").then((m) => ({ default: m.EnrollDevicePage })),
);
const AccessDeniedPage = lazyRoute(() =>
    import("./pages/AccessDeniedPage").then((m) => ({ default: m.AccessDeniedPage })),
);
const HouseOverviewPage = lazyRoute(() =>
    import("./pages/HouseOverviewPage").then((m) => ({ default: m.HouseOverviewPage })),
);
const HouseAssetDetailPage = lazyRoute(() =>
    import("./pages/HouseAssetDetailPage").then((m) => ({ default: m.HouseAssetDetailPage })),
);
const HouseElectricalPage = lazyRoute(() =>
    import("./pages/HouseElectricalPage").then((m) => ({ default: m.HouseElectricalPage })),
);
const HouseRelationshipsPage = lazyRoute(() =>
    import("./pages/HouseRelationshipsPage").then((m) => ({ default: m.HouseRelationshipsPage })),
);
const HouseManualsPage = lazyRoute(() =>
    import("./pages/HouseManualsPage").then((m) => ({ default: m.HouseManualsPage })),
);
const HouseBinderPage = lazyRoute(() =>
    import("./pages/HouseBinderPage").then((m) => ({ default: m.HouseBinderPage })),
);
const HouseTwinPage = lazyRoute(() =>
    import("./pages/HouseTwinPage").then((m) => ({ default: m.HouseTwinPage })),
);
const StatsPage = lazyRoute(() => import("./pages/StatsPage").then((m) => ({ default: m.StatsPage })));

class RouteErrorBoundary extends Component<
    { children: ReactNode },
    { error: Error | null; recovering: boolean }
> {
    public constructor(props: { children: ReactNode }) {
        super(props);
        this.state = { error: null, recovering: false };
    }

    public static getDerivedStateFromError(error: Error): { error: Error; recovering: boolean } {
        return { error, recovering: false };
    }

    public componentDidCatch(error: Error, info: ErrorInfo): void {
        if (isStaleChunkError(error) && recoverFromStaleChunk()) {
            this.setState({ recovering: true });
            return;
        }
        console.error("Sentinel route error:", error, info);
    }

    public render(): ReactNode {
        if (this.state.recovering) {
            return <RouteSkeleton label="Loading latest Sentinel update…" />;
        }
        if (this.state.error) {
            const isUpdateMismatch = isStaleChunkError(this.state.error);
            return (
                <ErrorSurface
                    kind="surface"
                    title={isUpdateMismatch ? "Sentinel updated" : undefined}
                    description={
                        isUpdateMismatch
                            ? "A new version of Sentinel just landed on your server. Reload to pull the latest assets."
                            : undefined
                    }
                    retryLabel={isUpdateMismatch ? "Load Latest Version" : undefined}
                    error={this.state.error}
                    onRetry={() => {
                        if (isUpdateMismatch) {
                            recoverFromStaleChunk(true);
                            return;
                        }
                        this.setState({ error: null, recovering: false });
                    }}
                    onGoHome={() => {
                        if (isUpdateMismatch) {
                            recoverFromStaleChunk(true);
                            return;
                        }
                        this.setState({ error: null, recovering: false });
                        window.location.assign("/");
                    }}
                />
            );
        }
        return this.props.children;
    }
}

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 15_000,
            retry: 1,
            refetchOnWindowFocus: false,
        },
    },
});

const wsClient = new SentinelWsClient(queryClient);

// Hydrate non-sensitive household snapshots immediately from IndexedDB for 0ms iOS PWA cold resume
if (typeof window !== "undefined") {
    void hydrateQueryClientFromVault(queryClient);
    attachQueryVaultPersistence(queryClient);
}

function AuthenticatedShell({ onLogout }: { onLogout: () => void }) {
    const { session, canAccessPath } = useSession();
    const pathname = useRouterState({ select: (s) => s.location.pathname });

    useEffect(() => {
        wsClient.connect();
        const unsub = wsClient.subscribe("dashboard-primary", {
            resource_ids: [],
            capabilities: [],
            integration_ids: [],
            event_types: [],
            space_ids: [],
            include_runtime_health: true,
            include_command_progress: true,
            include_automations: true,
        });

        // Silent foreground re-sync on iPhone PWA resume (visibilitychange + bfcache pageshow)
        let lastResumeSync = 0;
        const onForegroundResume = () => {
            if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
            const now = Date.now();
            if (now - lastResumeSync < 2500) return;
            lastResumeSync = now;
            if (wsClient.getStatus().state !== "connected") {
                wsClient.reconnectNow();
            }
            void queryClient.invalidateQueries({ refetchType: "active" });
        };
        const onPageShow = (ev: PageTransitionEvent) => {
            if (ev.persisted) onForegroundResume();
        };
        document.addEventListener("visibilitychange", onForegroundResume);
        window.addEventListener("pageshow", onPageShow);

        return () => {
            document.removeEventListener("visibilitychange", onForegroundResume);
            window.removeEventListener("pageshow", onPageShow);
            unsub();
            wsClient.disconnect();
        };
    }, []);

    const allowed = canAccessPath(pathname);
    const req = routeRequirement(pathname);

    return (
        <RouteErrorBoundary>
            <AppShell session={session} wsClient={wsClient} onLogout={onLogout}>
                <RouteErrorBoundary>
                    {allowed ? (
                        <Suspense fallback={<RouteSkeleton />}>
                            <Outlet />
                        </Suspense>
                    ) : (
                        <Suspense fallback={<RouteSkeleton />}>
                            <RestrictedAccessScreen areaLabel={req.label} requiredScope={req.scope} />
                        </Suspense>
                    )}
                </RouteErrorBoundary>
            </AppShell>
        </RouteErrorBoundary>
    );
}

function buildRouter(onLogout: () => void) {
    const rootRoute = createRootRoute({
        component: () => <AuthenticatedShell onLogout={onLogout} />,
    });

    const workspaceRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        validateSearch: (search: Record<string, unknown>): { ws?: string } => ({
            ws: typeof search.ws === "string" ? search.ws : undefined,
        }),
        component: WorkspacePage,
    });
    const appsRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/apps",
        component: LauncherAppsPage,
    });
    const assistantRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/assistant",
        validateSearch: (search: Record<string, unknown>): { voice?: string; task?: string } => ({
            ...(search.voice === "1" || search.voice === 1 ? { voice: "1" } : {}),
            ...(search.task === "1" || search.task === 1 ? { task: "1" } : {}),
        }),
        component: AssistantPage,
    });
    const readerRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/reader",
        component: ReaderPage,
    });
    const themesRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/themes",
        component: ThemesPage,
    });
    const overviewRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/overview",
        component: OverviewPage,
    });
    const resourcesRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/resources",
        component: ResourcesPage,
    });
    const resourceDetailRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/resources/$resourceId",
        component: () => {
            const { resourceId } = resourceDetailRoute.useParams();
            return <ResourceDetailPage resourceId={resourceId} />;
        },
    });
    const spacesRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/spaces",
        component: SpacesPage,
    });
    const securityRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/security",
        validateSearch: (
            search: Record<string, unknown>,
        ): {
            camera?: string;
            mode?: "live" | "timeline";
            ts?: number;
            event?: string;
            push_action?: string;
        } => {
            const camera =
                typeof search.camera === "string" && search.camera.trim().length > 0
                    ? search.camera.trim()
                    : typeof search.camera === "number" && Number.isFinite(search.camera)
                      ? String(search.camera)
                      : undefined;
            const mode = search.mode === "live" || search.mode === "timeline" ? search.mode : undefined;
            const rawTs =
                typeof search.ts === "number"
                    ? search.ts
                    : typeof search.ts === "string"
                      ? Number(search.ts)
                      : Number.NaN;
            const ts = Number.isFinite(rawTs) && rawTs > 1_000_000_000_000 ? Math.floor(rawTs) : undefined;
            const event =
                typeof search.event === "string" && search.event.trim().length > 0
                    ? search.event.trim()
                    : typeof search.event === "number" && Number.isFinite(search.event)
                      ? String(search.event)
                      : undefined;
            const push_action =
                typeof search.push_action === "string" && search.push_action.trim().length > 0
                    ? search.push_action.trim()
                    : undefined;
            return {
                ...(camera ? { camera } : {}),
                ...(mode ? { mode } : {}),
                ...(ts !== undefined ? { ts } : {}),
                ...(event ? { event } : {}),
                ...(push_action ? { push_action } : {}),
            };
        },
        component: SecurityPage,
    });
    const climateRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/climate",
        component: ClimatePage,
    });
    const lightsRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/lights",
        component: LightsPage,
    });
    const appliancesRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/appliances",
        component: AppliancesPage,
    });
    const networkRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/network",
        component: NetworkPage,
    });
    const activityRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/activity",
        component: ActivityPage,
    });
    const integrationsRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/integrations",
        component: IntegrationsPage,
    });
    const homekitRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/homekit",
        component: HomeKitPage,
    });
    const automationsRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/automations",
        component: AutomationsPage,
    });
    const runtimeRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/runtime",
        component: RuntimePage,
    });
    const trustRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/trust",
        component: TrustPage,
    });
    const aiApiRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/ai-api",
        component: AiApiPage,
    });
    const systemRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/system",
        validateSearch: (
            search: Record<string, unknown>,
        ): {
            tab?: "household" | "firewall" | "mobile" | "notifications" | "guest" | "backups" | "system";
        } => {
            const t = search.tab;
            if (
                t === "household" ||
                t === "firewall" ||
                t === "mobile" ||
                t === "notifications" ||
                t === "guest" ||
                t === "backups" ||
                t === "system"
            ) {
                return { tab: t };
            }
            return {};
        },
        component: SystemPage,
    });
    const houseRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/house",
        component: HouseOverviewPage,
    });
    const houseAssetDetailRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/house/assets/$assetId",
        component: () => {
            const { assetId } = houseAssetDetailRoute.useParams();
            return <HouseAssetDetailPage assetId={assetId} />;
        },
    });
    const houseElectricalRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/house/electrical",
        component: HouseElectricalPage,
    });
    const houseRelationshipsRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/house/relationships",
        component: HouseRelationshipsPage,
    });
    const houseManualsRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/house/manuals",
        validateSearch: (search: Record<string, unknown>) => ({
            tab:
                search.tab === "manuals" || search.tab === "maintenance" || search.tab === "tasks"
                    ? search.tab
                    : undefined,
        }),
        component: HouseManualsPage,
    });
    const houseBinderRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/house/binder",
        component: HouseBinderPage,
    });
    const houseTwinRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/house/twin",
        component: HouseTwinPage,
    });
    const runbookIndexRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/runbook",
        component: () => <RunbookPage />,
    });
    const runbookPageRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/runbook/$slug",
        component: () => {
            const { slug } = runbookPageRoute.useParams();
            return <RunbookPage initialSlug={slug} />;
        },
    });
    const telemetryRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/telemetry",
        component: TelemetryPage,
    });
    const statsRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/stats",
        validateSearch: (search: Record<string, unknown>) => ({
            wrapped: search.wrapped === "1" || search.wrapped === 1 ? "1" : undefined,
        }),
        component: StatsPage,
    });
    const labRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/lab",
        component: LabPage,
    });
    const weatherRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/weather",
        component: WeatherPage,
    });
    const radarRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/radar",
        component: RadarPage,
    });

    const children = [
        workspaceRoute,
        appsRoute,
        assistantRoute,
        readerRoute,
        themesRoute,
        houseRoute,
        houseAssetDetailRoute,
        houseElectricalRoute,
        houseRelationshipsRoute,
        houseManualsRoute,
        houseBinderRoute,
        houseTwinRoute,
        runbookIndexRoute,
        runbookPageRoute,
        telemetryRoute,
        statsRoute,
        overviewRoute,
        resourcesRoute,
        resourceDetailRoute,
        spacesRoute,
        securityRoute,
        climateRoute,
        weatherRoute,
        radarRoute,
        lightsRoute,
        appliancesRoute,
        networkRoute,
        activityRoute,
        integrationsRoute,
        homekitRoute,
        automationsRoute,
        runtimeRoute,
        trustRoute,
        aiApiRoute,
        systemRoute,
        ...(import.meta.env.DEV ? [labRoute] : []),
    ];

    return createRouter({
        routeTree: rootRoute.addChildren(children),
        defaultPreload: "intent",
        defaultViewTransition: true,
        defaultPendingComponent: RouteSkeleton,
        defaultNotFoundComponent: NotFoundScreen,
        defaultErrorComponent: ({ error, reset }) => (
            <ErrorSurface
                kind="surface"
                error={error}
                onRetry={reset}
                onGoHome={() => window.location.assign("/")}
            />
        ),
    });
}

function SentinelBootstrap() {
    const [manualSession, setManualSession] = useState<AuthSessionInfo | null>(null);
    const pwa = usePwa();

    const {
        data: authStatus,
        isLoading,
        isError,
        error,
        refetch,
    } = useQuery({
        queryKey: ["auth-status"],
        queryFn: shellApi.authStatus,
        retry: false,
    });

    const activeSession = manualSession ?? authStatus?.session ?? null;

    // Strip transient ?cf_auth=1 query param once Zero Trust edge login returns to Sentinel
    useEffect(() => {
        if (typeof window === "undefined") return;
        const url = new URL(window.location.href);
        if (url.searchParams.has("cf_auth")) {
            url.searchParams.delete("cf_auth");
            window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
        }
    }, []);

    // Smoothly dissolve the frame-0 branded Sentinel launch splash once auth settles & React has painted
    useEffect(() => {
        if (isLoading || pwa.isApplyingUpdate) return;
        const splash = document.getElementById("sentinel-splash");
        if (!splash) return;
        const elapsed = typeof performance !== "undefined" ? performance.now() : 400;
        const minHoldMs = Math.max(0, 360 - elapsed);
        let removeTimer: number | null = null;
        let raf1 = 0;
        let raf2 = 0;
        const fadeTimer = window.setTimeout(() => {
            raf1 = window.requestAnimationFrame(() => {
                raf2 = window.requestAnimationFrame(() => {
                    splash.dataset.state = "hidden";
                    removeTimer = window.setTimeout(() => {
                        splash.remove();
                    }, 340);
                });
            });
        }, minHoldMs);
        return () => {
            window.clearTimeout(fadeTimer);
            if (raf1) window.cancelAnimationFrame(raf1);
            if (raf2) window.cancelAnimationFrame(raf2);
            if (removeTimer !== null) {
                window.clearTimeout(removeTimer);
            }
        };
    }, [isLoading, pwa.isApplyingUpdate]);

    useEffect(() => {
        if (activeSession) {
            setCsrfToken(activeSession.csrf_token);
        }
    }, [activeSession]);

    // Quietly refresh the local Offline Emergency & Breaker Vault once signed in and online
    useEffect(() => {
        if (!activeSession || !pwa.isOnline) return;
        const timer = window.setTimeout(() => {
            void Promise.all([import("./api/endpointsDomain"), import("./pwa/offlineVault")]).then(
                ([{ endpointsDomain }, vault]) =>
                    Promise.allSettled([
                        endpointsDomain
                            .houseListCircuits(null)
                            .then((rows) => vault.saveOfflineCircuits(rows)),
                        endpointsDomain.houseListAssets(null).then((rows) => vault.saveOfflineAssets(rows)),
                        endpointsDomain.houseListDocuments().then((rows) => vault.saveOfflineDocuments(rows)),
                    ]),
            );
        }, 2500);
        return () => window.clearTimeout(timer);
    }, [activeSession, pwa.isOnline]);

    const handleLogout = useCallback(() => {
        void shellApi.authLogout().finally(() => {
            setCsrfToken("");
            setManualSession(null);
            queryClient.clear();
            void clearQueryCacheVault();
            if ("caches" in window) {
                void caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))));
            }
            void refetch();
        });
    }, [refetch]);

    const router = useMemo(() => buildRouter(handleLogout), [handleLogout]);
    const pendingDeepLinkRef = useRef<string | null>(null);
    const hasActiveSessionRef = useRef(false);

    // Handle instant SPA deep-link navigation when the user taps a Web Push notification
    // while Sentinel is already open, backgrounded, or mid-boot.
    useEffect(() => {
        if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
        const onSwMessage = (event: MessageEvent) => {
            const data = event.data as { type?: string; url?: string } | null;
            if (!data || data.type !== "SENTINEL_NAVIGATE" || typeof data.url !== "string") return;
            event.ports?.[0]?.postMessage("ok");
            try {
                const parsed = new URL(data.url, window.location.origin);
                if (parsed.origin !== window.location.origin) return;
                const relative = `${parsed.pathname}${parsed.search}${parsed.hash}`;
                if (hasActiveSessionRef.current) {
                    void router.navigate({ href: relative });
                } else {
                    pendingDeepLinkRef.current = relative;
                    try {
                        window.history.replaceState(null, "", relative);
                    } catch {
                        // ignore history errors
                    }
                }
            } catch {
                // ignore malformed notification deep link
            }
        };
        navigator.serviceWorker.addEventListener("message", onSwMessage);
        return () => navigator.serviceWorker.removeEventListener("message", onSwMessage);
    }, [router]);

    useEffect(() => {
        hasActiveSessionRef.current = Boolean(activeSession);
        if (!activeSession || !pendingDeepLinkRef.current) return;
        const target = pendingDeepLinkRef.current;
        pendingDeepLinkRef.current = null;
        void router.navigate({ href: target, replace: true });
    }, [activeSession, router]);

    return (
        <ThemeProvider authenticated={Boolean(activeSession)} userId={activeSession?.user_id ?? null}>
            <PwaUpdateOverlay />
            {isLoading ? (
                <BootLoadingScreen />
            ) : isError && !activeSession ? (
                <ErrorSurface
                    kind="offline"
                    fullScreen
                    error={error}
                    onRetry={() => {
                        void refetch();
                    }}
                />
            ) : !activeSession ? (
                <Suspense fallback={<BootLoadingScreen />}>
                    <AuthPage
                        setupRequired={Boolean(authStatus?.setup_required)}
                        hasPasskeys={Boolean(authStatus?.has_passkeys)}
                        onAuthenticated={(sess) => setManualSession(sess)}
                    />
                </Suspense>
            ) : (
                <SessionProvider session={activeSession} onSessionChange={setManualSession}>
                    <RouterProvider router={router} />
                </SessionProvider>
            )}
        </ThemeProvider>
    );
}

function dismissStandaloneSplash(): void {
    if (typeof document === "undefined") return;
    const splash = document.getElementById("sentinel-splash");
    if (!splash) return;
    splash.dataset.state = "hidden";
    window.setTimeout(() => splash.remove(), 340);
}

function StandaloneRouteShell({ children }: { children: ReactNode }) {
    useEffect(() => {
        dismissStandaloneSplash();
    }, []);
    return (
        <QueryClientProvider client={queryClient}>
            <Suspense fallback={<BootLoadingScreen />}>{children}</Suspense>
        </QueryClientProvider>
    );
}

export function App() {
    const pathname = typeof window !== "undefined" ? window.location.pathname : "/";
    const isGuestPortalRoute = pathname === "/guest" || pathname.startsWith("/guest/");
    const isStatusBoardRoute = pathname === "/status" || pathname.startsWith("/status/");
    const isTvCompanionRoute = pathname === "/tv" || pathname === "/tv/";
    const tvRoomMatch = pathname.match(/^\/tv\/([^/]+)\/?$/);
    const isEnrollRoute = pathname === "/enroll" || pathname.startsWith("/enroll/");
    const isAccessDeniedRoute = pathname === "/access-denied" || pathname.startsWith("/access-denied/");

    if (isGuestPortalRoute) {
        return (
            <StandaloneRouteShell>
                <GuestPortalPage />
            </StandaloneRouteShell>
        );
    }

    if (isStatusBoardRoute) {
        return (
            <StandaloneRouteShell>
                <StatusBoardPage />
            </StandaloneRouteShell>
        );
    }

    if (isTvCompanionRoute) {
        return (
            <StandaloneRouteShell>
                <TvCompanionAppPage />
            </StandaloneRouteShell>
        );
    }

    if (tvRoomMatch && tvRoomMatch[1]) {
        return (
            <StandaloneRouteShell>
                <TvCanvasPage roomSlug={decodeURIComponent(tvRoomMatch[1])} />
            </StandaloneRouteShell>
        );
    }

    if (isEnrollRoute) {
        return (
            <StandaloneRouteShell>
                <EnrollDevicePage />
            </StandaloneRouteShell>
        );
    }

    if (isAccessDeniedRoute) {
        return (
            <StandaloneRouteShell>
                <AccessDeniedPage />
            </StandaloneRouteShell>
        );
    }

    return (
        <QueryClientProvider client={queryClient}>
            <HotkeysProvider>
                <SentinelBootstrap />
            </HotkeysProvider>
        </QueryClientProvider>
    );
}
