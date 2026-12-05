import { useCallback, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
    ArrowRight,
    BarChart3,
    Bot,
    ChevronDown,
    ChevronRight,
    Compass,
    Download,
    Home,
    Lightbulb,
    LogOut,
    Maximize2,
    Menu,
    Network,
    Palette,
    Plug,
    QrCode,
    Rss,
    Search,
    ShieldCheck,
    Thermometer,
    Users,
    Video,
    Workflow,
    X,
} from "lucide-react";
import type { AuthSessionInfo } from "../api/client";
import { useSession } from "../auth/useSession";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import type { NavItem } from "../navigation/registry";
import { hapticTap } from "../pwa/nativeCapabilities";
import { useTheme } from "../theme/useTheme";
import { SentinelLogo } from "./SentinelLogo";
import { UserAvatar } from "./UserAvatar";

const DOCK_TABS = [
    { path: "/", label: "Home", icon: Compass, exact: true },
    { path: "/security", label: "Cameras", icon: Video, exact: false },
    { path: "/climate", label: "Climate", icon: Thermometer, exact: false },
    { path: "/lights", label: "Lights", icon: Lightbulb, exact: false },
] as const;

const SHEET_LINKS = [
    {
        path: "/assistant",
        label: "AI Assistant",
        description: "Agentic home chat, camera vision & model upgrades",
        icon: Bot,
    },
    {
        path: "/reader",
        label: "RSS Reader",
        description: "Subscriptions, full-text reader mode & saved",
        icon: Rss,
    },
    {
        path: "/stats",
        label: "Home Stats & Wrapped",
        description: "Household pulse, insights & annual review",
        icon: BarChart3,
    },
    {
        path: "/appliances",
        label: "Devices",
        description: "Appliances, air purifiers & smart plugs",
        icon: Plug,
    },
    {
        path: "/automations",
        label: "Automations",
        description: "Smart recipes, solar rules & timers",
        icon: Workflow,
    },
    {
        path: "/house",
        label: "House Registry",
        description: "Panels, circuits, manuals & maintenance",
        icon: Home,
    },
    {
        path: "/network",
        label: "Network",
        description: "UniFi hardware, clients & Guest Wi-Fi",
        icon: Network,
    },
    {
        path: "/homekit",
        label: "Apple Home",
        description: "HomeKit bridge & pairing code",
        icon: ShieldCheck,
    },
    {
        path: "/system",
        label: "People & Settings",
        description: "Household members, presence & backups",
        icon: Users,
    },
    {
        path: "/themes",
        label: "Appearance",
        description: "Themes & display preferences",
        icon: Palette,
    },
] as const;

export function MobileNavSheet({
    pathname,
    open,
    onOpenChange,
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
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const dockRef = useRef<HTMLDivElement>(null);
    const suppressClickRef = useRef(false);
    const touchDragRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        dragged: boolean;
        lastSlot: number;
    } | null>(null);
    const { activeTheme, allThemes, selectTheme } = useTheme();
    const { canAccessPath, canAccessSection } = useSession();

    const visibleDockTabs = DOCK_TABS.filter((tab) => canAccessPath(tab.path));
    const visibleSheetLinks = SHEET_LINKS.filter((item) => canAccessPath(item.path));

    const closeSheet = useCallback(() => onOpenChange(false), [onOpenChange]);
    const swipe = useSwipeToDismiss({
        onDismiss: closeSheet,
        enabled: open,
    });

    const isPathActive = (path: string, exact = false) =>
        exact ? pathname === path : pathname === path || pathname.startsWith(`${path}/`);

    const isMoreActive =
        visibleSheetLinks.some((item) => isPathActive(item.path)) ||
        secondaryItems.some((item) => isPathActive(item.path));

    const slotCount = visibleDockTabs.length + 1;
    const moreSlotIndex = visibleDockTabs.length;
    const matchedTabIndex = visibleDockTabs.findIndex((tab) => isPathActive(tab.path, tab.exact));
    const activeSlotIndex = open || isMoreActive ? moreSlotIndex : matchedTabIndex >= 0 ? matchedTabIndex : 0;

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
        // Strictly touch-only sliding Liquid Glass lens — mouse/trackpad stays normal click
        if (e.pointerType !== "touch") return;
        touchDragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            dragged: false,
            lastSlot: activeSlotIndex,
        };
    };

    const handleDockPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = touchDragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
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
            hapticTap();
        }
        const nextFloat = computeRubberBandSlot(e.clientX);
        setDragIndex(nextFloat);
        const snapped = Math.min(slotCount - 1, Math.max(0, Math.round(nextFloat)));
        if (snapped !== drag.lastSlot) {
            drag.lastSlot = snapped;
            hapticTap();
        }
    };

    const finishDockDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
        const drag = touchDragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        const wasDragged = drag.dragged;
        const targetSlot = drag.lastSlot;
        touchDragRef.current = null;
        setDragIndex(null);

        if (!wasDragged || cancelled) return;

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
            }
        }
    };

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

    // Compute subtle optical glass-edge magnification & refraction shift for each tab as the lens passes over it
    const getOpticalSlotStyle = (slotIdx: number): CSSProperties | undefined => {
        if (!isDragging) return undefined;
        const delta = slotIdx - displayFloatIndex;
        const absDelta = Math.abs(delta);
        if (absDelta >= 0.9) return undefined;
        // Center of lens magnifies smoothly; curved glass edge gently pushes/bends content outward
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
                className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pt-1 pb-[max(0.6rem,calc(env(safe-area-inset-bottom,0px)-6px))] md:hidden"
            >
                <div
                    ref={dockRef}
                    onPointerDown={handleDockPointerDown}
                    onPointerMove={handleDockPointerMove}
                    onPointerUp={(e) => finishDockDrag(e, false)}
                    onPointerCancel={(e) => finishDockDrag(e, true)}
                    onClickCapture={(e) => {
                        if (suppressClickRef.current) {
                            e.preventDefault();
                            e.stopPropagation();
                            suppressClickRef.current = false;
                        }
                    }}
                    style={{
                        gridTemplateColumns: `repeat(${slotCount}, minmax(0, 1fr))`,
                        touchAction: "pan-y",
                    }}
                    className="sentinel-liquid-dock pointer-events-auto grid select-none rounded-full p-1"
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
                            <Link
                                key={tab.path}
                                to={tab.path}
                                draggable={false}
                                aria-current={active ? "page" : undefined}
                                onClick={() => {
                                    if (!active) hapticTap();
                                }}
                                style={getOpticalSlotStyle(idx)}
                                className={`relative z-10 flex min-h-[52px] min-w-0 flex-col items-center justify-center gap-1 rounded-full px-1 py-1.5 text-[11px] transition-all duration-200 ${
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
                            </Link>
                        );
                    })}

                    <button
                        type="button"
                        onClick={() => {
                            hapticTap();
                            onOpenChange(!open);
                        }}
                        aria-expanded={open}
                        aria-haspopup="dialog"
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
                    </button>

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

            {/* Swipe-Down Native Bottom Sheet (Zero collision with Dynamic Island) */}
            {open && (
                <div
                    className="fixed inset-0 z-[70] md:hidden"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Sentinel menu"
                >
                    <div
                        ref={swipe.overlayRef}
                        className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                        onClick={swipe.dismissAnimated}
                        aria-hidden="true"
                    />
                    <div
                        ref={swipe.sheetRef}
                        className="sentinel-sheet-in sentinel-glass-sheet fixed inset-x-0 bottom-0 z-10 flex max-h-[88dvh] flex-col rounded-t-[24px] pb-[max(1rem,env(safe-area-inset-bottom,0px))]"
                    >
                        {/* Swipe Handle + Sheet Header */}
                        <div
                            ref={swipe.handleRef}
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
                                        <div className="text-[17px] font-semibold tracking-tight text-[var(--text-primary)]">
                                            Sentinel
                                        </div>
                                        <div className="text-[11.5px] text-[var(--text-muted)]">
                                            Swipe down to close · Smart Home &amp; House
                                        </div>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={swipe.dismissAnimated}
                                    aria-label="Close navigation menu"
                                    className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl bg-[var(--bg-subtle)]/80 text-[var(--text-muted)] transition active:scale-95 hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-5 w-5" />
                                </button>
                            </div>
                        </div>

                        {/* Scrollable Editorial Body */}
                        <div
                            ref={swipe.bodyRef}
                            className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4"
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

                            {/* Quick Action Tiles: Guest Wi-Fi QR & Wall View */}
                            <div
                                className={`grid gap-2 ${
                                    (canAccessSection("network") ? 1 : 0) + 1 + (showInstallButton ? 1 : 0) >=
                                    3
                                        ? "grid-cols-3"
                                        : "grid-cols-2"
                                }`}
                            >
                                {canAccessSection("network") && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeSheet();
                                            onOpenGuestWifi();
                                        }}
                                        className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 text-[13px] font-semibold text-[var(--text-primary)] transition active:scale-95 hover:border-[var(--accent)]/50"
                                    >
                                        <QrCode className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                        <span className="truncate">Guest Wi-Fi</span>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeSheet();
                                        onToggleWallView();
                                    }}
                                    className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 text-[13px] font-semibold text-[var(--text-primary)] transition active:scale-95 hover:border-[var(--accent)]/50"
                                >
                                    <Maximize2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate">Wall View</span>
                                </button>
                                {showInstallButton && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeSheet();
                                            onInstallApp();
                                        }}
                                        className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 text-[13px] font-semibold text-[var(--accent)] transition active:scale-95"
                                    >
                                        <Download className="h-4 w-4 shrink-0" />
                                        <span className="truncate">Install</span>
                                    </button>
                                )}
                            </div>

                            {/* Divided Editorial Section List */}
                            {visibleSheetLinks.length > 0 && (
                                <ul className="divide-y divide-[var(--border-subtle)]/65 border-y border-[var(--border-subtle)]/65">
                                    {visibleSheetLinks.map((item) => {
                                        const Icon = item.icon;
                                        const active = isPathActive(item.path);
                                        return (
                                            <li key={item.path}>
                                                <Link
                                                    to={item.path}
                                                    onClick={closeSheet}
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
                                                    onClick={() => selectTheme(t.id)}
                                                    className={`flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-[12.5px] font-medium transition active:scale-[0.98] ${
                                                        active
                                                            ? "sentinel-nav-pill-active border-transparent font-semibold"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)]"
                                                    }`}
                                                >
                                                    <span
                                                        className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-white/15"
                                                        style={{ backgroundColor: t.palette.accent }}
                                                    />
                                                    <span className="truncate">{t.name}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* Collapsible Power Tools */}
                            {secondaryItems.length > 0 && (
                                <div className="pt-1">
                                    <button
                                        type="button"
                                        onClick={() => setShowAdvanced((v) => !v)}
                                        className="flex min-h-[40px] w-full cursor-pointer items-center justify-between rounded-xl px-2 text-[12.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <span>Tools &amp; Admin</span>
                                        {showAdvanced ? (
                                            <ChevronDown className="h-4 w-4" />
                                        ) : (
                                            <ChevronRight className="h-4 w-4" />
                                        )}
                                    </button>
                                    {showAdvanced && (
                                        <div className="mt-2 space-y-3">
                                            {[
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
                                                    ids: ["apps", "reader", "lab"],
                                                },
                                            ].map((grp) => {
                                                const grpItems = secondaryItems.filter((i) =>
                                                    grp.ids.includes(i.id),
                                                );
                                                if (grpItems.length === 0) return null;
                                                return (
                                                    <div key={grp.label} className="space-y-1.5">
                                                        <div className="px-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            {grp.label}
                                                        </div>
                                                        <div className="grid grid-cols-2 gap-1.5">
                                                            {grpItems.map((item) => {
                                                                const Icon = item.icon;
                                                                const active = isPathActive(item.path);
                                                                return (
                                                                    <Link
                                                                        key={item.id}
                                                                        to={item.path}
                                                                        onClick={closeSheet}
                                                                        className={`flex min-h-[40px] items-center gap-2 rounded-xl px-3 text-[13px] transition-colors ${
                                                                            active
                                                                                ? "sentinel-nav-pill-active font-semibold"
                                                                                : "bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                                        }`}
                                                                    >
                                                                        <Icon className="h-4 w-4 shrink-0" />
                                                                        <span className="truncate">
                                                                            {item.label}
                                                                        </span>
                                                                    </Link>
                                                                );
                                                            })}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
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
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition active:bg-[var(--bg-hover)]"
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
                                    className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--bg-subtle)] px-3 text-[12.5px] font-medium text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                                >
                                    <LogOut className="h-4 w-4" />
                                    <span>Sign out</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
