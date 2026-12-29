import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ChevronDown, ChevronUp, Plus, Search, Star, X } from "lucide-react";
import { api, type LauncherApp } from "../api/client";
import { AppIcon } from "../icons/iconCatalog";
import { hapticTap } from "../pwa/nativeCapabilities";

function resolveAppHref(app: LauncherApp): string {
    const raw = (app.local_url || app.url || app.external_url || "").trim();
    if (!raw) return "#";
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return raw;
    return `https://${raw}`;
}

function resolveAppHost(app: LauncherApp): string {
    const href = resolveAppHref(app);
    try {
        return new URL(href).host.replace(/^www\./, "");
    } catch {
        return href.replace(/^https?:\/\//, "").split("/")[0] || "";
    }
}

function healthDotClass(app: LauncherApp): string | null {
    const state = app.health_status?.state;
    if (!state || state === "unknown") return null;
    if (state === "online") return "bg-[var(--status-ok)]";
    if (state === "degraded") return "bg-[var(--status-warn)]";
    if (state === "offline") return "bg-[var(--status-err)]";
    return null;
}

export interface HomeAppLauncherCardProps {
    apps: LauncherApp[];
    onOpenAddApp?: () => void;
    compact?: boolean;
}

/**
 * First-class Home Screen Quick Apps & Bookmarks launcher.
 * Displays real cached favicons / catalog icons via `<AppIcon>`, live health dots,
 * frequency + favorite sorting, instant filtering, and 1-click launch tracking.
 */
export function HomeAppLauncherCard({ apps, onOpenAddApp, compact = false }: HomeAppLauncherCardProps) {
    const [query, setQuery] = useState("");
    const [expanded, setExpanded] = useState(false);

    const sortedApps = useMemo(() => {
        const active = apps.filter((a) => !a.archived);
        return [...active].sort((a, b) => {
            if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
            const launchDiff = (b.launch_count ?? 0) - (a.launch_count ?? 0);
            if (launchDiff !== 0) return launchDiff;
            const orderDiff = (a.display_order ?? 0) - (b.display_order ?? 0);
            if (orderDiff !== 0) return orderDiff;
            return a.name.localeCompare(b.name);
        });
    }, [apps]);

    const filteredApps = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return sortedApps;
        return sortedApps.filter((app) => {
            const host = resolveAppHost(app).toLowerCase();
            return (
                app.name.toLowerCase().includes(q) ||
                host.includes(q) ||
                (app.group_name ?? "").toLowerCase().includes(q) ||
                (app.tags ?? []).some((t) => t.toLowerCase().includes(q))
            );
        });
    }, [sortedApps, query]);

    const defaultLimit = compact ? 8 : 12;
    const isFiltering = query.trim().length > 0;
    const visibleApps = expanded || isFiltering ? filteredApps : filteredApps.slice(0, defaultLimit);
    const hasMore = !isFiltering && filteredApps.length > defaultLimit;

    const handleLaunch = (app: LauncherApp) => {
        hapticTap("light");
        void api.recordAppLaunch(app.id).catch(() => undefined);
    };

    if (sortedApps.length === 0 && !onOpenAddApp) {
        return null;
    }

    return (
        <section
            aria-label="Quick Apps & Bookmarks"
            className={`sentinel-surface-card rounded-2xl border border-[var(--border-subtle)] ${
                compact ? "space-y-2.5 p-3.5" : "space-y-3 p-4"
            }`}
        >
            {/* Header row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <Link
                        to="/apps"
                        className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                    >
                        Apps &amp; Links
                    </Link>
                    {sortedApps.length > 0 && (
                        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--text-muted)]">
                            {sortedApps.length}
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-2">
                    {!compact && sortedApps.length > 8 && (
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                type="text"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder="Filter apps…"
                                aria-label="Filter launcher apps"
                                className="h-7.5 w-36 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 pr-6 pl-7.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition focus:w-48 focus:border-[var(--accent)] focus:outline-none"
                            />
                            {query && (
                                <button
                                    type="button"
                                    aria-label="Clear app filter"
                                    onClick={() => setQuery("")}
                                    className="absolute top-1/2 right-1.5 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            )}
                        </div>
                    )}

                    {hasMore && (
                        <button
                            type="button"
                            onClick={() => setExpanded((v) => !v)}
                            className="inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            <span>{expanded ? "Less" : `All ${filteredApps.length}`}</span>
                            {expanded ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                            )}
                        </button>
                    )}

                    {onOpenAddApp && (
                        <button
                            type="button"
                            onClick={onOpenAddApp}
                            title="Add app link"
                            className="inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                        >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Add</span>
                        </button>
                    )}

                    <Link
                        to="/apps"
                        className="text-[11.5px] font-semibold text-[var(--accent)] hover:underline"
                    >
                        Manage →
                    </Link>
                </div>
            </div>

            {/* App Grid with Real Favicons */}
            {visibleApps.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-5 text-center text-[12.5px] text-[var(--text-muted)]">
                    {isFiltering
                        ? `No apps matched “${query}”.`
                        : "Add your favorite home servers, tools, and bookmarks for 1-click access."}
                </div>
            ) : compact ? (
                <div className="grid grid-cols-4 gap-2">
                    {visibleApps.map((app) => {
                        const href = resolveAppHref(app);
                        const host = resolveAppHost(app);
                        const dotCls = healthDotClass(app);
                        return (
                            <a
                                key={app.id}
                                href={href}
                                target={app.open_mode === "same_tab" ? "_self" : "_blank"}
                                rel="noreferrer"
                                onClick={() => handleLaunch(app)}
                                title={`${app.name}${host ? ` (${host})` : ""}`}
                                className="group relative flex flex-col items-center gap-1.5 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 px-2 py-2.5 text-center transition active:scale-95 hover:border-[var(--accent)]/55 hover:bg-[var(--bg-hover)]/65"
                            >
                                <div className="relative">
                                    <AppIcon
                                        icon={app.icon}
                                        fallbackName={app.name}
                                        size="md"
                                        className="rounded-xl"
                                    />
                                    {dotCls && (
                                        <span
                                            aria-label={`Status: ${app.health_status?.state}`}
                                            className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-canvas)] ${dotCls}`}
                                        />
                                    )}
                                </div>
                                <span className="w-full truncate text-[11px] font-medium leading-tight text-[var(--text-primary)]">
                                    {app.name}
                                </span>
                            </a>
                        );
                    })}
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                    {visibleApps.map((app) => {
                        const href = resolveAppHref(app);
                        const host = resolveAppHost(app);
                        const dotCls = healthDotClass(app);
                        const latency = app.health_status?.latency_ms;
                        return (
                            <a
                                key={app.id}
                                href={href}
                                target={app.open_mode === "same_tab" ? "_self" : "_blank"}
                                rel="noreferrer"
                                onClick={() => handleLaunch(app)}
                                title={`${app.name}${host ? ` · ${host}` : ""}${
                                    latency ? ` (${latency}ms)` : ""
                                }`}
                                className="group relative flex min-w-0 items-center gap-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 px-2.5 py-2.5 text-left transition hover:-translate-y-[1px] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)]/65"
                            >
                                <div className="relative shrink-0">
                                    <AppIcon
                                        icon={app.icon}
                                        fallbackName={app.name}
                                        size="md"
                                        className="rounded-xl"
                                    />
                                    {dotCls && (
                                        <span
                                            aria-label={`Status: ${app.health_status?.state}`}
                                            className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-canvas)] ${dotCls}`}
                                        />
                                    )}
                                </div>

                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1">
                                        <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                            {app.name}
                                        </span>
                                        {app.favorite && (
                                            <Star className="h-2.5 w-2.5 shrink-0 fill-[var(--status-warn)] text-[var(--status-warn)]" />
                                        )}
                                    </div>
                                    {host && (
                                        <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                            {host}
                                        </div>
                                    )}
                                </div>

                                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 transition group-hover:text-[var(--accent)] group-hover:opacity-100" />
                            </a>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
