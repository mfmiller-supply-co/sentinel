import { Link } from "@tanstack/react-router";
import {
    Check,
    ChevronDown,
    ChevronRight,
    Eye,
    Gift,
    LogOut,
    Maximize2,
    Minimize2,
    PanelLeftClose,
    PanelLeftOpen,
    QrCode,
    Search,
    Settings,
    Sparkles,
    Users,
} from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import type { AuthSessionInfo, RoleSummary, Workspace } from "../../api/client";
import { formatShortcutParts, resolveShortcutKey, type ShortcutOverrides } from "../../hotkeys/registry";
import type { NavItem } from "../../navigation/registry";
import { SentinelLogo } from "../SentinelLogo";
import { UserAvatar } from "../UserAvatar";
import { KbdChord } from "../shellPrimitives";
import { NAV_SECTIONS, SECONDARY_NAV_GROUPS } from "./navConstants";

export interface ShellSidebarProps {
    session: AuthSessionInfo;
    householdName: string;
    isRightSidebar: boolean;
    effectiveRail: boolean;
    kioskMode: boolean;
    showDesktopAiFooter: boolean;
    canAccessAssistant: boolean;
    canAccessNetwork: boolean;
    canImpersonate: boolean;
    isImpersonating: boolean;
    isSwitchingRole: boolean;
    availableRoles: RoleSummary[];
    inspectMenuOpen: boolean;
    setInspectMenuOpen: Dispatch<SetStateAction<boolean>>;
    impersonateRole: (roleId: string | null) => Promise<void>;
    aiDockOpen: boolean;
    isAssistantRoute: boolean;
    toggleAiDock: () => void;
    overrides: ShortcutOverrides;
    items: NavItem[];
    primaryItems: NavItem[];
    secondaryItems: NavItem[];
    workspaces: Workspace[];
    unreadFeedCount: number;
    wrappedUnopened: boolean;
    wrappedYear: number;
    systemNavExpanded: boolean;
    onSecondaryRoute: boolean;
    toggleSystemNav: () => void;
    setSidebarRail: (rail: boolean) => void;
    setPaletteOpen: (open: boolean) => void;
    setGuestWifiOpen: (open: boolean) => void;
    setProfileOpen: (open: boolean) => void;
    handleToggleKiosk: () => void;
    isItemActive: (item: NavItem) => boolean;
    onLogout: () => void;
}

export function ShellSidebar({
    session,
    householdName,
    isRightSidebar,
    effectiveRail,
    kioskMode,
    showDesktopAiFooter,
    canAccessAssistant,
    canAccessNetwork,
    canImpersonate,
    isImpersonating,
    isSwitchingRole,
    availableRoles,
    inspectMenuOpen,
    setInspectMenuOpen,
    impersonateRole,
    aiDockOpen,
    isAssistantRoute,
    toggleAiDock,
    overrides,
    items,
    primaryItems,
    secondaryItems,
    workspaces,
    unreadFeedCount,
    wrappedUnopened,
    wrappedYear,
    systemNavExpanded,
    onSecondaryRoute,
    toggleSystemNav,
    setSidebarRail,
    setPaletteOpen,
    setGuestWifiOpen,
    setProfileOpen,
    handleToggleKiosk,
    isItemActive,
    onLogout,
}: ShellSidebarProps) {
    const settingsNav = items.find((i) => i.id === "system") ?? null;
    const settingsActive = settingsNav ? isItemActive(settingsNav) : false;

    return (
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
                        <PanelLeftClose className={`h-4 w-4 ${isRightSidebar ? "-scale-x-100" : ""}`} />
                    </button>
                )}
            </div>

            {/* Top Utility Controls: Expand (when collapsed) & Search */}
            <div
                className={
                    effectiveRail ? "flex flex-col items-center gap-1.5 px-2.5 pt-2.5 pb-1" : "px-3.5 pt-3.5"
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
                        {canAccessAssistant && (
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
                            ? `${wrappedYear} Home Wrapped`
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
                        const active = isItemActive(item);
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
                                            : aiDockOpen
                                              ? "border border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 font-semibold text-[var(--accent)]"
                                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon className="h-[18px] w-[18px] shrink-0 text-[var(--accent)]" />
                                    <span className="max-w-full truncate text-[10.5px] font-medium leading-none">
                                        {shortLabel}
                                    </span>
                                    {aiDockOpen && !active && (
                                        <span
                                            aria-hidden="true"
                                            className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                                        />
                                    )}
                                </button>
                            );
                        }
                        return (
                            <Link
                                key={item.id}
                                to={item.path}
                                activeOptions={{ exact: item.path === "/" }}
                                search={isWrappedGift ? { wrapped: "1" } : undefined}
                                title={label}
                                aria-label={label}
                                aria-current={active ? "page" : undefined}
                                className={`group relative flex w-full shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 py-2.5 transition-all duration-150 active:scale-95 ${
                                    active
                                        ? "sentinel-nav-pill-active font-semibold"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon
                                    className={`h-[18px] w-[18px] shrink-0 ${
                                        isWrappedGift || active ? "text-[var(--accent)]" : ""
                                    }`}
                                />
                                <span className="max-w-full truncate text-[10.5px] font-medium leading-none">
                                    {shortLabel}
                                </span>
                                {isWrappedGift && (
                                    <span
                                        aria-hidden="true"
                                        className="absolute top-1.5 right-1.5 h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]"
                                    />
                                )}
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
                                            ? `${wrappedYear} Wrapped`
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
                                                activeOptions={{ exact: item.path === "/" }}
                                                search={isWrappedGift ? { wrapped: "1" } : undefined}
                                                aria-current={active ? "page" : undefined}
                                                className={`group flex min-h-[38px] items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[13.5px] transition-all duration-150 active:scale-[0.98] ${
                                                    active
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
                                                <span className="min-w-0 flex-1 truncate">{label}</span>
                                                {isWrappedGift && (
                                                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-[var(--accent)]">
                                                        New
                                                    </span>
                                                )}
                                                {item.id === "reader" && unreadFeedCount > 0 && (
                                                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--accent)]">
                                                        {unreadFeedCount > 99 ? "99+" : unreadFeedCount}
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
                                                {SECONDARY_NAV_GROUPS.map((grp) => {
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
                                                                    item.id === "system" ? Users : item.icon;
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
                                                                        activeOptions={{
                                                                            exact: item.path === "/",
                                                                        }}
                                                                        aria-current={
                                                                            active ? "page" : undefined
                                                                        }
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
                    effectiveRail ? "flex flex-col items-center gap-1 px-2.5 py-2.5" : "space-y-2.5 px-3 py-3"
                }`}
            >
                {effectiveRail ? (
                    <>
                        {canAccessNetwork && (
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
                        {settingsNav && (
                            <Link
                                to={settingsNav.path}
                                title="Settings"
                                aria-label="Settings"
                                aria-current={settingsActive ? "page" : undefined}
                                className={`flex h-9 w-full items-center justify-center rounded-xl transition-colors active:scale-95 ${
                                    settingsActive
                                        ? "sentinel-nav-pill-active"
                                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Settings className="h-[18px] w-[18px]" />
                            </Link>
                        )}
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
                        <div className={`grid gap-1.5 ${canAccessNetwork ? "grid-cols-2" : "grid-cols-1"}`}>
                            {canAccessNetwork && (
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

                        {settingsNav && (
                            <Link
                                to={settingsNav.path}
                                aria-current={settingsActive ? "page" : undefined}
                                className={`flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-[13px] transition-colors active:scale-[0.98] ${
                                    settingsActive
                                        ? "sentinel-nav-pill-active font-semibold"
                                        : "font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Settings
                                    className={`h-4 w-4 shrink-0 ${
                                        settingsActive ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                                    }`}
                                />
                                <span className="min-w-0 flex-1 truncate">Settings</span>
                            </Link>
                        )}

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
                                                    const active = session.impersonating_role_id === r.id;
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
    );
}
