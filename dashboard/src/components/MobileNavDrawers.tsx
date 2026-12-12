import { useCallback, useMemo, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
    ArrowRight,
    Baby,
    Check,
    ChevronDown,
    ChevronRight,
    Compass,
    Download,
    Lightbulb,
    ListChecks,
    LogOut,
    Maximize2,
    Mic,
    Power,
    QrCode,
    RotateCcw,
    Search,
    Shield,
    SlidersHorizontal,
    Smartphone,
    Sparkles,
    Video,
    X,
    type LucideIcon,
} from "lucide-react";
import { api, sentinelQueries, type AuthSessionInfo } from "../api/client";
import { useSession } from "../auth/useSession";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { getVisibleNavItems, type NavItem } from "../navigation/registry";
import {
    ALL_DOCK_CANDIDATES,
    DEFAULT_DOCK_PATHS,
    updateMobilePrefs,
    useMobilePrefs,
} from "../pwa/mobilePreferences";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { useTheme } from "../theme/useTheme";
import { SentinelLogo } from "./SentinelLogo";
import { UserAvatar } from "./UserAvatar";

interface QuickActionEntry {
    id: string;
    label: string;
    subtitle: string;
    icon: LucideIcon;
    tone?: "accent" | "danger" | "default";
    onRun: () => void | Promise<void>;
}

export interface MobileNavDrawersProps {
    pathname: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    quickMenuPath: string | null;
    onQuickMenuPathChange: (path: string | null) => void;
    pinnedPaths: string[];
    session: AuthSessionInfo;
    navItems?: NavItem[];
    showInstallButton: boolean;
    onOpenSearch: () => void;
    onOpenGuestWifi: () => void;
    onToggleWallView: () => void;
    onInstallApp: () => void;
    onOpenProfile: () => void;
    onLogout: () => void;
}

export function MobileNavDrawers({
    pathname,
    open,
    onOpenChange,
    quickMenuPath,
    onQuickMenuPathChange,
    pinnedPaths,
    session,
    navItems,
    showInstallButton,
    onOpenSearch,
    onOpenGuestWifi,
    onToggleWallView,
    onInstallApp,
    onOpenProfile,
    onLogout,
}: MobileNavDrawersProps) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const mobilePrefs = useMobilePrefs();
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [customizeOpen, setCustomizeOpen] = useState(false);
    const { activeTheme, allThemes, selectTheme } = useTheme();
    const { canAccessPath, canAccessSection } = useSession();

    const { data: resources = [] } = useQuery({
        ...sentinelQueries.resources(),
        enabled: quickMenuPath === "/security" || quickMenuPath === "/lights",
        staleTime: 30_000,
    });
    const { data: unifiedScenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: api.listUnifiedScenes,
        enabled: quickMenuPath === "/" || quickMenuPath === "/lights",
        staleTime: 30_000,
    });

    const isPathActive = useCallback(
        (path: string, exact = false) => {
            if (exact) return pathname === path;
            if (path === "/house" && (pathname === "/house/twin" || pathname.startsWith("/house/twin/"))) {
                return false;
            }
            return pathname === path || pathname.startsWith(`${path}/`);
        },
        [pathname],
    );

    const { homeAndControlItems, houseAndNetworkItems, systemAdminItems, isSystemAdminActive } =
        useMemo(() => {
            const pinnedSet = new Set(pinnedPaths);
            const source = (
                navItems ??
                getVisibleNavItems().filter((item) => !item.isSubRoute && canAccessPath(item.path))
            ).filter((item) => !item.isSubRoute && !pinnedSet.has(item.path));

            const homeControl = source.filter(
                (item) => item.group === "home" || item.group === "rooms_systems",
            );
            const houseNetwork = source.filter((item) => item.group === "house_network");
            const systemAdmin = source.filter((item) => item.group === "system_admin");
            const systemActive = systemAdmin.some((item) => isPathActive(item.path));

            return {
                homeAndControlItems: homeControl,
                houseAndNetworkItems: houseNetwork,
                systemAdminItems: systemAdmin,
                isSystemAdminActive: systemActive,
            };
        }, [navItems, pinnedPaths, canAccessPath, isPathActive]);

    const closeSheet = useCallback(() => onOpenChange(false), [onOpenChange]);
    const closeQuickMenu = useCallback(() => onQuickMenuPathChange(null), [onQuickMenuPathChange]);
    const swipe = useSwipeToDismiss({
        onDismiss: closeSheet,
        enabled: open,
        enableDetents: true,
        initialDetent: "medium",
        mediumPeekRatio: 0.16,
        mobileOnly: false,
    });
    const quickSwipe = useSwipeToDismiss({
        onDismiss: closeQuickMenu,
        enabled: quickMenuPath !== null,
        mobileOnly: false,
    });

    const handleToggleDockPath = (path: string) => {
        hapticTap("light");
        const current = [...mobilePrefs.dockPaths];
        const idx = current.indexOf(path);
        let next: string[];
        if (idx >= 0) {
            if (current.length <= 2) {
                toast.info("Keep at least 2 pinned tabs in the bottom dock.");
                return;
            }
            next = current.filter((p) => p !== path);
            const replacement = ALL_DOCK_CANDIDATES.find(
                (c) => !next.includes(c.path) && c.path !== path && canAccessPath(c.path),
            );
            if (replacement && next.length < 4) {
                next.push(replacement.path);
            }
        } else {
            next = [...current.slice(0, 3), path];
        }
        const updated = updateMobilePrefs({ dockPaths: next });
        void api
            .putPreference("mobile_experience", updated as unknown as Record<string, unknown>)
            .catch(() => {});
    };

    const handleMoveDockTab = (index: number, delta: -1 | 1) => {
        const nextIdx = index + delta;
        if (nextIdx < 0 || nextIdx >= mobilePrefs.dockPaths.length) return;
        hapticTap("light");
        const next = [...mobilePrefs.dockPaths];
        const item = next[index];
        const other = next[nextIdx];
        if (!item || !other) return;
        next[index] = other;
        next[nextIdx] = item;
        const updated = updateMobilePrefs({ dockPaths: next });
        void api
            .putPreference("mobile_experience", updated as unknown as Record<string, unknown>)
            .catch(() => {});
    };

    const handleResetDock = () => {
        hapticTap("medium");
        const updated = updateMobilePrefs({ dockPaths: [...DEFAULT_DOCK_PATHS] });
        void api
            .putPreference("mobile_experience", updated as unknown as Record<string, unknown>)
            .catch(() => {});
        toast.ok("Bottom bar reset to defaults.");
    };

    const quickActions = useMemo((): QuickActionEntry[] => {
        if (!quickMenuPath) return [];
        const close = () => onQuickMenuPathChange(null);

        if (quickMenuPath === "/assistant") {
            return [
                {
                    id: "ai-voice",
                    label: "Hold-to-Talk Voice Mode",
                    subtitle: "Jump straight into Sentinel voice command",
                    icon: Mic,
                    tone: "accent",
                    onRun: () => {
                        close();
                        void navigate({ to: "/assistant", search: { voice: "1" } });
                    },
                },
                {
                    id: "ai-task",
                    label: "Start Multi-Step Task Mode",
                    subtitle: "Deterministic chained workflow execution",
                    icon: ListChecks,
                    onRun: () => {
                        close();
                        void navigate({ to: "/assistant", search: { task: "1" } });
                    },
                },
                {
                    id: "ai-open",
                    label: "Open Sentinel AI Chat",
                    subtitle: "Continue your latest household conversation",
                    icon: Sparkles,
                    onRun: () => {
                        close();
                        void navigate({ to: "/assistant" });
                    },
                },
            ];
        }

        if (quickMenuPath === "/lights") {
            const items: QuickActionEntry[] = [
                {
                    id: "lights-all-off",
                    label: "Turn Off All Indoor Lights",
                    subtitle: "Leaves porch & exterior safety lights untouched",
                    icon: Power,
                    tone: "danger",
                    onRun: async () => {
                        close();
                        hapticTap("medium");
                        try {
                            const res = await api.shortcutAction({ action: "all_lights_off" });
                            hapticTap("success");
                            toast.ok(res.summary);
                            void queryClient.invalidateQueries({ queryKey: ["resources"] });
                        } catch (err) {
                            toast.err(err instanceof Error ? err.message : "Could not turn off lights");
                        }
                    },
                },
            ];
            for (const scene of unifiedScenes.slice(0, 3)) {
                items.push({
                    id: `scene-${scene.id}`,
                    label: `Run "${scene.name}"`,
                    subtitle: `Unified scene · ${scene.actions.length} actions`,
                    icon: Sparkles,
                    tone: "accent",
                    onRun: async () => {
                        close();
                        hapticTap("medium");
                        try {
                            const res = await api.shortcutAction({
                                action: "run_scene",
                                scene_id: scene.id,
                            });
                            hapticTap("success");
                            toast.ok(res.summary);
                            void queryClient.invalidateQueries({ queryKey: ["resources"] });
                        } catch (err) {
                            toast.err(err instanceof Error ? err.message : "Could not run scene");
                        }
                    },
                });
            }
            items.push({
                id: "lights-open",
                label: "Open Lights & Rooms",
                subtitle: "Dimmers, colors & room controls",
                icon: Lightbulb,
                onRun: () => {
                    close();
                    void navigate({ to: "/lights" });
                },
            });
            return items;
        }

        if (quickMenuPath === "/security") {
            const cameras = resources.filter((r) => r.kind === "camera" || r.kind === "doorbell").slice(0, 4);
            const items: QuickActionEntry[] = cameras.map((cam) => ({
                id: `cam-${cam.id}`,
                label: cam.name,
                subtitle: cam.kind === "doorbell" ? "Doorbell live view & intercom" : "Open live feed",
                icon: Video,
                tone: cam.kind === "doorbell" ? "accent" : "default",
                onRun: () => {
                    close();
                    void navigate({ to: "/security", search: { camera: cam.id, mode: "live" } });
                },
            }));
            items.push({
                id: "cams-all",
                label: "All Cameras & Detections",
                subtitle: "Live grid, AI search & timeline",
                icon: Shield,
                onRun: () => {
                    close();
                    void navigate({ to: "/security" });
                },
            });
            return items;
        }

        if (quickMenuPath === "/") {
            const items: QuickActionEntry[] = unifiedScenes.slice(0, 3).map((scene) => ({
                id: `home-scene-${scene.id}`,
                label: scene.name,
                subtitle: `Run scene (${scene.actions.length} actions)`,
                icon: Sparkles,
                tone: "accent",
                onRun: async () => {
                    close();
                    hapticTap("medium");
                    try {
                        const res = await api.shortcutAction({ action: "run_scene", scene_id: scene.id });
                        hapticTap("success");
                        toast.ok(res.summary);
                        void queryClient.invalidateQueries({ queryKey: ["resources"] });
                    } catch (err) {
                        toast.err(err instanceof Error ? err.message : "Failed to activate scene");
                    }
                },
            }));
            if (canAccessSection("network")) {
                items.push({
                    id: "home-wifi",
                    label: "Guest Wi-Fi QR Pass",
                    subtitle: "Instant scannable QR code for visitors",
                    icon: QrCode,
                    onRun: () => {
                        close();
                        onOpenGuestWifi();
                    },
                });
            }
            items.push({
                id: "home-shortcuts",
                label: "iPhone Shortcuts & Action Button",
                subtitle: "Wire Siri, Lock Screen & mobile prefs",
                icon: Smartphone,
                onRun: () => {
                    close();
                    void navigate({ to: "/system", search: { tab: "mobile" } });
                },
            });
            return items;
        }

        const candidate = ALL_DOCK_CANDIDATES.find((c) => c.path === quickMenuPath);
        return [
            {
                id: "tab-open",
                label: `Open ${candidate?.label ?? "Section"}`,
                subtitle: candidate?.description ?? "Navigate to section",
                icon: candidate?.icon ?? Compass,
                tone: "accent",
                onRun: () => {
                    close();
                    void navigate({ to: quickMenuPath });
                },
            },
            {
                id: "tab-customize",
                label: "Customize Bottom Bar",
                subtitle: "Swap or reorder your 4 pinned mobile tabs",
                icon: SlidersHorizontal,
                onRun: () => {
                    close();
                    setCustomizeOpen(true);
                    onOpenChange(true);
                },
            },
        ];
    }, [
        quickMenuPath,
        onQuickMenuPathChange,
        navigate,
        queryClient,
        unifiedScenes,
        resources,
        canAccessSection,
        onOpenGuestWifi,
        onOpenChange,
    ]);

    const preferredIds = [
        activeTheme.id,
        "gruvbox-dark-hard",
        "gruvbox-dark-medium",
        "gruvbox-light-medium",
        "catppuccin-mocha",
    ];
    const quickThemes = preferredIds
        .filter((id, idx) => preferredIds.indexOf(id) === idx)
        .map((id) => allThemes.find((t) => t.id === id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
        .slice(0, 4);

    const quickMenuMeta = quickMenuPath ? ALL_DOCK_CANDIDATES.find((c) => c.path === quickMenuPath) : null;

    return (
        <>
            {/* Long-Press Dock Tab Quick Actions Sheet (Accessible Dialog + Swipe-to-Dismiss) */}
            <Dialog.Root
                open={quickMenuPath !== null}
                onOpenChange={(next) => {
                    if (!next) {
                        quickSwipe.dismissAnimated();
                    }
                }}
            >
                <Dialog.Portal>
                    <Dialog.Backdrop
                        ref={quickSwipe.overlayRef}
                        className="fixed inset-0 z-[75] bg-black/55 backdrop-blur-[4px] md:hidden"
                    />
                    <Dialog.Popup
                        ref={quickSwipe.sheetRef}
                        initialFocus={(openType) => {
                            const isCoarse =
                                openType === "touch" ||
                                (typeof window !== "undefined" &&
                                    window.matchMedia("(pointer: coarse)").matches);
                            return isCoarse ? false : undefined;
                        }}
                        className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-[76] flex max-h-[78dvh] flex-col overflow-hidden rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] md:hidden"
                    >
                        <div
                            ref={quickSwipe.handleRef}
                            style={{ touchAction: "none" }}
                            className="shrink-0 cursor-grab select-none active:cursor-grabbing"
                        >
                            <div className="flex justify-center pt-3 pb-1.5" aria-hidden="true">
                                <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                            </div>
                            <div className="flex items-center justify-between border-b border-[var(--border-subtle)]/70 px-5 pt-1 pb-3">
                                <div>
                                    <Dialog.Title className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                                        {quickMenuMeta?.label ?? "Quick Actions"}
                                    </Dialog.Title>
                                    <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                                        Long-press shortcut · tap an action or swipe down
                                    </Dialog.Description>
                                </div>
                                <button
                                    type="button"
                                    onClick={quickSwipe.dismissAnimated}
                                    aria-label="Close quick actions"
                                    className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-5 w-5" />
                                </button>
                            </div>
                        </div>
                        <div
                            ref={quickSwipe.bodyRef}
                            className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-5 pt-3.5 pb-6"
                        >
                            {quickActions.map((act) => {
                                const Icon = act.icon;
                                return (
                                    <button
                                        key={act.id}
                                        type="button"
                                        onClick={() => void act.onRun()}
                                        className={`flex min-h-[52px] w-full cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition active:scale-[0.98] ${
                                            act.tone === "danger"
                                                ? "border-[var(--status-err)]/30 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                                : act.tone === "accent"
                                                  ? "border-[var(--accent)]/35 bg-[var(--accent-soft)]/70 text-[var(--text-primary)]"
                                                  : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <span
                                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                                                act.tone === "danger"
                                                    ? "bg-[var(--status-err)]/15 text-[var(--status-err)]"
                                                    : act.tone === "accent"
                                                      ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                      : "bg-[var(--bg-subtle)] text-[var(--accent)]"
                                            }`}
                                        >
                                            <Icon className="h-4 w-4" />
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[14px] font-semibold">
                                                {act.label}
                                            </span>
                                            <span className="block truncate text-[11.5px] text-[var(--text-muted)]">
                                                {act.subtitle}
                                            </span>
                                        </span>
                                        <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                    </button>
                                );
                            })}
                        </div>
                    </Dialog.Popup>
                </Dialog.Portal>
            </Dialog.Root>

            {/* Bidirectional iOS Detent Bottom Navigation Drawer (M.F. Miller Supply Co. architecture) */}
            <Dialog.Root
                open={open}
                onOpenChange={(next) => {
                    if (next) {
                        onOpenChange(true);
                    } else {
                        swipe.dismissAnimated();
                    }
                }}
            >
                <Dialog.Portal>
                    <Dialog.Backdrop
                        ref={swipe.overlayRef}
                        className="fixed inset-0 z-[70] bg-black/55 backdrop-blur-[5px] md:hidden"
                    />
                    <Dialog.Popup
                        ref={swipe.sheetRef}
                        data-testid="mobile-more-sheet"
                        initialFocus={(openType) => {
                            const isCoarse =
                                openType === "touch" ||
                                (typeof window !== "undefined" &&
                                    window.matchMedia("(pointer: coarse)").matches);
                            return isCoarse ? false : undefined;
                        }}
                        className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-[71] flex max-h-[92dvh] flex-col rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] md:hidden"
                    >
                        {/* Swipe Handle + Sheet Header */}
                        <div
                            ref={swipe.handleRef}
                            data-testid="mobile-more-handle"
                            style={{ touchAction: "none" }}
                            className="shrink-0 cursor-grab select-none active:cursor-grabbing"
                        >
                            <div className="flex justify-center pt-3 pb-1.5" aria-hidden="true">
                                <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                            </div>

                            <div className="flex items-center justify-between border-b border-[var(--border-subtle)]/70 px-5 pt-1 pb-3">
                                <div className="flex items-center gap-2.5">
                                    <SentinelLogo size={28} />
                                    <div>
                                        <Dialog.Title className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
                                            Sentinel
                                        </Dialog.Title>
                                        <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                                            Swipe up to expand · Swipe down to close
                                        </Dialog.Description>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={swipe.dismissAnimated}
                                    aria-label="Close navigation menu"
                                    className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-5 w-5" />
                                </button>
                            </div>
                        </div>

                        {/* Scrollable Editorial Body */}
                        <div
                            ref={swipe.bodyRef}
                            className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 pt-4 pb-16"
                        >
                            {/* Search & Commands Bar */}
                            <button
                                type="button"
                                onClick={() => {
                                    closeSheet();
                                    onOpenSearch();
                                }}
                                className="flex min-h-[48px] w-full cursor-pointer items-center justify-between rounded-xl border border-[var(--border-strong)]/70 bg-[var(--bg-canvas)]/75 px-4 text-[14.5px] font-medium text-[var(--text-primary)] transition active:scale-[0.99] hover:border-[var(--accent)]/60"
                            >
                                <span className="inline-flex items-center gap-3">
                                    <Search className="h-4.5 w-4.5 text-[var(--accent)]" aria-hidden="true" />
                                    Search devices, cameras &amp; house…
                                </span>
                                <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" aria-hidden="true" />
                            </button>

                            {/* Quick Action Tiles: Guest Wi-Fi, Wall View, iPhone Shortcuts, Install */}
                            <div className="grid grid-cols-2 gap-2">
                                {canAccessSection("network") && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeSheet();
                                            onOpenGuestWifi();
                                        }}
                                        className="flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 text-[13px] font-semibold text-[var(--text-primary)] transition active:scale-95 hover:border-[var(--accent)]/50"
                                    >
                                        <QrCode className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                        <span className="truncate">Guest Wi-Fi</span>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeSheet();
                                        void navigate({ to: "/system", search: { tab: "mobile" } });
                                    }}
                                    className="flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-3 text-[13px] font-semibold text-[var(--text-primary)] transition active:scale-95"
                                >
                                    <Smartphone className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate">iOS Shortcuts</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeSheet();
                                        void navigate({ to: "/system", search: { tab: "guest" } });
                                    }}
                                    className="flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--chart-4)]/35 bg-[var(--chart-4)]/12 px-3 text-[13px] font-semibold text-[var(--text-primary)] transition active:scale-95"
                                >
                                    <Baby className="h-4 w-4 shrink-0 text-[var(--chart-4)]" />
                                    <span className="truncate">Babysitter Mode</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeSheet();
                                        onToggleWallView();
                                    }}
                                    className="flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 text-[13px] font-semibold text-[var(--text-primary)] transition active:scale-95 hover:border-[var(--accent)]/50"
                                >
                                    <Maximize2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate">Wall View</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setCustomizeOpen((v) => !v);
                                    }}
                                    className={`flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 text-[13px] font-semibold transition active:scale-95 ${
                                        canAccessSection("network") ? "col-span-2" : ""
                                    } ${
                                        customizeOpen
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-primary)]"
                                    }`}
                                >
                                    <SlidersHorizontal className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate">Edit Dock</span>
                                </button>
                                {showInstallButton && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeSheet();
                                            onInstallApp();
                                        }}
                                        className="col-span-2 flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 text-[13px] font-semibold text-[var(--accent)] transition active:scale-95"
                                    >
                                        <Download className="h-4 w-4 shrink-0" />
                                        <span className="truncate">Install Sentinel on Home Screen</span>
                                    </button>
                                )}
                            </div>

                            {/* Inline Customizable Bottom Dock Editor */}
                            {customizeOpen && (
                                <div className="space-y-3 rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg-canvas)]/75 p-3.5">
                                    <div className="flex items-center justify-between gap-2">
                                        <div>
                                            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                                Customize Bottom Bar (4 Slots)
                                            </div>
                                            <div className="text-[11px] text-[var(--text-muted)]">
                                                Tap any destination to pin it into your dock
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleResetDock}
                                            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] font-semibold text-[var(--text-secondary)]"
                                        >
                                            <RotateCcw className="h-3 w-3" />
                                            Reset
                                        </button>
                                    </div>

                                    {/* Current Pinned Order */}
                                    <div className="grid grid-cols-4 gap-1.5">
                                        {mobilePrefs.dockPaths.map((p, idx) => {
                                            const item = ALL_DOCK_CANDIDATES.find((c) => c.path === p);
                                            const Icon = item?.icon ?? Compass;
                                            return (
                                                <div
                                                    key={p}
                                                    className="flex flex-col items-center gap-1 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/50 p-1.5 text-center"
                                                >
                                                    <Icon className="h-4 w-4 text-[var(--accent)]" />
                                                    <span className="max-w-full truncate text-[10.5px] font-semibold text-[var(--text-primary)]">
                                                        {item?.label ?? p}
                                                    </span>
                                                    <div className="flex items-center gap-1">
                                                        <button
                                                            type="button"
                                                            disabled={idx === 0}
                                                            onClick={() => handleMoveDockTab(idx, -1)}
                                                            aria-label={`Move ${item?.label ?? p} left`}
                                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[12px] text-[var(--text-secondary)] disabled:opacity-30"
                                                        >
                                                            ←
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={
                                                                idx === mobilePrefs.dockPaths.length - 1
                                                            }
                                                            onClick={() => handleMoveDockTab(idx, 1)}
                                                            aria-label={`Move ${item?.label ?? p} right`}
                                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[12px] text-[var(--text-secondary)] disabled:opacity-30"
                                                        >
                                                            →
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {/* All Candidates Picker */}
                                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                                        {ALL_DOCK_CANDIDATES.filter((c) => canAccessPath(c.path)).map(
                                            (cand) => {
                                                const pinned = mobilePrefs.dockPaths.includes(cand.path);
                                                const Icon = cand.icon;
                                                return (
                                                    <button
                                                        key={cand.path}
                                                        type="button"
                                                        onClick={() => handleToggleDockPath(cand.path)}
                                                        className={`flex min-h-[44px] cursor-pointer items-center justify-between gap-1.5 rounded-xl border px-2.5 text-[11.5px] font-semibold transition active:scale-95 ${
                                                            pinned
                                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 text-[var(--text-secondary)]"
                                                        }`}
                                                    >
                                                        <span className="flex min-w-0 items-center gap-1.5">
                                                            <Icon className="h-3.5 w-3.5 shrink-0" />
                                                            <span className="truncate">{cand.label}</span>
                                                        </span>
                                                        {pinned && <Check className="h-3 w-3 shrink-0" />}
                                                    </button>
                                                );
                                            },
                                        )}
                                    </div>
                                </div>
                            )}

                            {/* Grouped Navigation Lists Derived from Registry */}
                            {[
                                { key: "home_control", title: "Home & Control", items: homeAndControlItems },
                                {
                                    key: "house_network",
                                    title: "House & Network",
                                    items: houseAndNetworkItems,
                                },
                            ].map(
                                (group) =>
                                    group.items.length > 0 && (
                                        <div key={group.key} className="space-y-2">
                                            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                {group.title}
                                            </div>
                                            <ul className="divide-y divide-[var(--border-subtle)]/65 border-y border-[var(--border-subtle)]/65">
                                                {group.items.map((item) => {
                                                    const Icon = item.icon;
                                                    const active = isPathActive(item.path, item.path === "/");
                                                    return (
                                                        <li key={item.id}>
                                                            <Link
                                                                to={item.path}
                                                                onClick={() => {
                                                                    hapticTap("light");
                                                                    closeSheet();
                                                                }}
                                                                className={`group flex min-h-[54px] items-center justify-between gap-3 py-2.5 transition-colors active:opacity-75 ${
                                                                    active
                                                                        ? "text-[var(--accent)]"
                                                                        : "text-[var(--text-primary)] hover:text-[var(--accent)]"
                                                                }`}
                                                            >
                                                                <div className="flex min-w-0 items-center gap-3.5">
                                                                    <span
                                                                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
                                                                            active
                                                                                ? "sentinel-nav-pill-active"
                                                                                : "bg-[var(--bg-subtle)]/80 text-[var(--text-muted)] group-hover:text-[var(--accent)]"
                                                                        }`}
                                                                    >
                                                                        <Icon
                                                                            className="h-[18px] w-[18px]"
                                                                            aria-hidden="true"
                                                                        />
                                                                    </span>
                                                                    <div className="min-w-0">
                                                                        <div className="truncate text-[15px] font-medium leading-tight">
                                                                            {item.label}
                                                                        </div>
                                                                        <div className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                                                                            {item.description}
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                                <ArrowRight
                                                                    className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--accent)]"
                                                                    aria-hidden="true"
                                                                />
                                                            </Link>
                                                        </li>
                                                    );
                                                })}
                                            </ul>
                                        </div>
                                    ),
                            )}

                            {/* Collapsible System & Admin */}
                            {systemAdminItems.length > 0 && (
                                <div className="pt-1">
                                    <button
                                        type="button"
                                        onClick={() => setShowAdvanced((v) => !v)}
                                        aria-expanded={showAdvanced || isSystemAdminActive}
                                        className="flex min-h-[44px] w-full cursor-pointer items-center justify-between rounded-xl px-2 text-[12.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <span className="font-mono text-[11px] font-semibold uppercase tracking-wider">
                                            System &amp; Admin
                                        </span>
                                        {showAdvanced || isSystemAdminActive ? (
                                            <ChevronDown className="h-4 w-4" />
                                        ) : (
                                            <ChevronRight className="h-4 w-4" />
                                        )}
                                    </button>
                                    {(showAdvanced || isSystemAdminActive) && (
                                        <div className="mt-2 grid grid-cols-2 gap-1.5">
                                            {systemAdminItems.map((item) => {
                                                const Icon = item.icon;
                                                const active = isPathActive(item.path);
                                                return (
                                                    <Link
                                                        key={item.id}
                                                        to={item.path}
                                                        onClick={closeSheet}
                                                        className={`flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-[13px] transition-colors ${
                                                            active
                                                                ? "sentinel-nav-pill-active font-semibold"
                                                                : "bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                        }`}
                                                    >
                                                        <Icon className="h-4 w-4 shrink-0" />
                                                        <span className="truncate">{item.label}</span>
                                                    </Link>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Quick Theme Switcher */}
                            {quickThemes.length > 0 && (
                                <div className="space-y-2">
                                    <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Quick Theme
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {quickThemes.map((t) => {
                                            const active = t.id === activeTheme.id;
                                            return (
                                                <button
                                                    key={t.id}
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        selectTheme(t.id);
                                                    }}
                                                    className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-[12.5px] font-medium transition active:scale-[0.98] ${
                                                        active
                                                            ? "sentinel-nav-pill-active border-transparent font-semibold"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)]"
                                                    }`}
                                                >
                                                    <span
                                                        className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-[var(--border-subtle)]"
                                                        style={{ backgroundColor: t.palette.accent }}
                                                    />
                                                    <span className="truncate">{t.name}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* Signed-in Household Profile Row */}
                            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-3">
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeSheet();
                                        onOpenProfile();
                                    }}
                                    className="flex min-h-[44px] min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition active:bg-[var(--bg-hover)]"
                                >
                                    <UserAvatar
                                        username={session.username}
                                        displayName={session.display_name}
                                        avatarUrl={session.avatar_data_url}
                                        size="sm"
                                    />
                                    <div className="min-w-0 leading-tight">
                                        <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                            {session.display_name || session.username}
                                        </div>
                                        <div className="truncate text-[12px] text-[var(--text-muted)]">
                                            {session.role_name} · Profile, Face ID &amp; Alerts
                                        </div>
                                    </div>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeSheet();
                                        onLogout();
                                    }}
                                    aria-label="Sign out"
                                    className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--bg-subtle)] px-3 text-[12.5px] font-medium text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                                >
                                    <LogOut className="h-4 w-4" />
                                    <span>Sign out</span>
                                </button>
                            </div>
                        </div>
                    </Dialog.Popup>
                </Dialog.Portal>
            </Dialog.Root>
        </>
    );
}
