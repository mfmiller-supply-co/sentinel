import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Activity,
    AppWindow,
    ArrowUpRight,
    Bookmark,
    Calendar,
    Camera,
    Clock,
    CloudSun,
    Cpu,
    ExternalLink,
    FileText,
    House,
    Lightbulb,
    Network,
    Play,
    PlugZap,
    Plus,
    RefreshCw,
    Rss,
    Search,
    Server,
    Settings2,
    Shield,
    SlidersHorizontal,
    Star,
    Terminal,
    Thermometer,
    WashingMachine,
    Workflow,
    X,
    type LucideIcon,
} from "lucide-react";
import { api, sentinelQueries, type LauncherApp, type WidgetInstance } from "../api/client";
import { DailyBriefingWidget } from "./DailyBriefingWidget";
import { FlipCalendarWidget, WorkspaceBrandWidget } from "./HeroWidgets";
import { QuickControlsWidget } from "./QuickControlsWidget";
import {
    AppliancesStatusWidget,
    ClimateControlWidget,
    LightsControlWidget,
    NetworkStatusWidget,
    SmartOutletsWidget,
} from "./SmartHomeWidgets";
import { SmoothCameraSnapshot, type CameraLens } from "../components/SmoothCameraSnapshot";
import { useCameraOrder } from "../hooks/useCameraOrder";
import { Badge, Button, StatusDot } from "../components/ui";
import { WeatherHeroAtmosphere } from "../components/weather/WeatherParticleCanvas";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { AppIcon } from "../icons/iconCatalog";
import {
    formatSearchUrl,
    matchShortcutChip,
    useSearchEngines,
    type SearchChip,
} from "../search/searchEngines";

export interface WidgetMeta {
    type: string;
    name: string;
    category: "Launcher" | "Information" | "Sentinel" | "Utilities";
    description: string;
    icon: LucideIcon;
    defaultColSpan: number;
    minColSpan: number;
    maxColSpan: number;
    defaultConfig: Record<string, unknown>;
}

export const WIDGET_CATALOG: WidgetMeta[] = [
    {
        type: "quick_controls",
        name: "Quick Controls",
        category: "Sentinel",
        description:
            "Pin your favorite lights, rooms, Hatch sound machine, thermostats, and plugs for 1-tap Home Screen control",
        icon: SlidersHorizontal,
        defaultColSpan: 6,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: { device_ids: [], show_sliders: true },
    },
    {
        type: "daily_briefing",
        name: "Daily Home Briefing",
        category: "Sentinel",
        description:
            "'While You Were Out' digest: doorbell rings, smart detections, saved bookmarks, offline devices, climate tips, and maintenance due",
        icon: Activity,
        defaultColSpan: 6,
        minColSpan: 4,
        maxColSpan: 12,
        defaultConfig: {},
    },
    {
        type: "workspace_brand",
        name: "Workspace Identity",
        category: "Launcher",
        description:
            "Customizable workspace card with optional uploaded icon and dynamic greeting or tagline",
        icon: Shield,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: {
            name: "",
            subtitle: "",
            show_greeting: true,
            icon_data_url: "",
            icon_style: "framed",
        },
    },
    {
        type: "flip_calendar",
        name: "Flip Calendar",
        category: "Utilities",
        description:
            "Mechanical split-flap calendar card with month banner, day leaf, weekday, and week number",
        icon: Calendar,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 6,
        defaultConfig: { calendar_style: "crimson", show_time: false, show_week: true },
    },
    {
        type: "search_bar",
        name: "Quick Search & Web Launcher",
        category: "Launcher",
        description: "Launch URLs, query search engines (g:, ddg:, gh:, mdn:, crates:), or filter apps",
        icon: Search,
        defaultColSpan: 12,
        minColSpan: 4,
        maxColSpan: 12,
        defaultConfig: { placeholder: "Search web (g:, gh:, ddg:) or open URL…" },
    },
    {
        type: "app_grid",
        name: "Applications Grid",
        category: "Launcher",
        description: "Container-responsive launcher tiles with icons, shortcuts, and live health dots",
        icon: AppWindow,
        defaultColSpan: 8,
        minColSpan: 4,
        maxColSpan: 12,
        defaultConfig: { favorites_only: false, group_name: "", max_items: 16 },
    },
    {
        type: "favorites",
        name: "Favorite Apps",
        category: "Launcher",
        description: "Pinned daily-driver apps and bookmarks for instant access",
        icon: Star,
        defaultColSpan: 6,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: { max_items: 12 },
    },
    {
        type: "recent_apps",
        name: "Recently Used Apps",
        category: "Launcher",
        description: "Most recently launched applications and bookmarks",
        icon: Clock,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: { max_items: 8 },
    },
    {
        type: "bookmarks",
        name: "Bookmarks List",
        category: "Launcher",
        description: "Compact categorized list of saved bookmarks",
        icon: Bookmark,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: { group_name: "", max_items: 10 },
    },
    {
        type: "clock",
        name: "Clock & Date",
        category: "Utilities",
        description: "Live local clock with optional secondary timezone display",
        icon: Clock,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 6,
        defaultConfig: { show_seconds: false, secondary_tz: "UTC" },
    },
    {
        type: "weather",
        name: "Local Weather",
        category: "Information",
        description: "Current conditions & daily range for a configured coordinate",
        icon: CloudSun,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 6,
        defaultConfig: { label: "Home", latitude: 40.7128, longitude: -74.006, unit: "F" },
    },
    {
        type: "markdown_notes",
        name: "Scratchpad Notes",
        category: "Utilities",
        description: "Persistent quick notes right inside your workspace",
        icon: FileText,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: {
            content: "## Today\n- Check Sentinel backups\n- Review unread RSS articles",
        },
    },
    {
        type: "rss_feed",
        name: "RSS / Atom Feed Stream",
        category: "Information",
        description: "Live aggregated headlines from Sentinel's native feed reader",
        icon: Rss,
        defaultColSpan: 6,
        minColSpan: 4,
        maxColSpan: 12,
        defaultConfig: { unread_only: false, max_items: 8, feed_id: "" },
    },
    {
        type: "infrastructure_status",
        name: "Household Infrastructure",
        category: "Sentinel",
        description: "Live Sentinel resource counts, Apple Home bridge status, and quick link",
        icon: Server,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: {},
    },
    {
        type: "service_health",
        name: "App Health Monitors",
        category: "Sentinel",
        description: "Opt-in HTTP/TCP monitored services with latency and status",
        icon: Activity,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: {},
    },
    {
        type: "runtime_health",
        name: "Sentinel Runtime Health",
        category: "Sentinel",
        description: "Supervised Tokio tasks, WebSocket clients, and command P95 latency",
        icon: Cpu,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: {},
    },
    {
        type: "camera_previews",
        name: "Camera Snapshots",
        category: "Sentinel",
        description: "Quick glance at UniFi Protect cameras with jump to live HD viewer",
        icon: Camera,
        defaultColSpan: 6,
        minColSpan: 4,
        maxColSpan: 12,
        defaultConfig: { max_cameras: 4 },
    },
    {
        type: "recent_events",
        name: "Live Events Feed",
        category: "Sentinel",
        description: "Real-time Sentinel domain events reconciled over WebSocket",
        icon: Activity,
        defaultColSpan: 6,
        minColSpan: 4,
        maxColSpan: 12,
        defaultConfig: { max_items: 8 },
    },
    {
        type: "automations_shortcuts",
        name: "Automation & Command Shortcuts",
        category: "Sentinel",
        description: "Trigger enabled Sentinel automations with one click",
        icon: Workflow,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: { max_items: 6 },
    },
    {
        type: "house_overview",
        name: "House Equipment & Systems",
        category: "Sentinel",
        description:
            "Summary of Electrical, HVAC, Water, Septic & Network equipment, open questions, and quick links",
        icon: House,
        defaultColSpan: 6,
        minColSpan: 4,
        maxColSpan: 12,
        defaultConfig: {},
    },
    {
        type: "climate_control",
        name: "Climate & Ecobee Thermostat",
        category: "Sentinel",
        description: "Tactile iPad thermostat dial, Heat/Cool/Auto/Off modes, humidity & indoor air quality",
        icon: Thermometer,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 8,
        defaultConfig: {},
    },
    {
        type: "lights_control",
        name: "Lights & Hue Scenes",
        category: "Sentinel",
        description: "1-tap room/light toggles, touch brightness sliders, and Philips Hue scenes",
        icon: Lightbulb,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 12,
        defaultConfig: {},
    },
    {
        type: "appliances_status",
        name: "Appliances (Bosch & LG)",
        category: "Sentinel",
        description: "Live dishwasher, oven, washer & dryer cycle progress bars and countdowns",
        icon: WashingMachine,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 8,
        defaultConfig: {},
    },
    {
        type: "smart_outlets",
        name: "Smart Outlets & Power",
        category: "Sentinel",
        description: "Local TP-Link Kasa & Shelly plug toggles with real-time wattage load",
        icon: PlugZap,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 8,
        defaultConfig: {},
    },
    {
        type: "network_status",
        name: "UniFi Network & PoE",
        category: "Sentinel",
        description: "Live WAN latency, switch PoE wattage, access points & connected clients",
        icon: Network,
        defaultColSpan: 4,
        minColSpan: 3,
        maxColSpan: 8,
        defaultConfig: {},
    },
];

export function getWidgetMeta(widgetType: string): WidgetMeta {
    return (
        WIDGET_CATALOG.find((w) => w.type === widgetType) ?? {
            type: widgetType,
            name: widgetType,
            category: "Utilities",
            description: "Custom widget",
            icon: Terminal,
            defaultColSpan: 4,
            minColSpan: 3,
            maxColSpan: 12,
            defaultConfig: {},
        }
    );
}

export function launchAppUrl(app: LauncherApp): void {
    void api.recordAppLaunch(app.id).catch(() => undefined);
    const target = app.url;
    if (target.startsWith("/")) {
        window.location.assign(target);
        return;
    }
    if (app.open_mode === "same_tab") {
        window.location.assign(target);
    } else if (app.open_mode === "popup") {
        window.open(target, "_blank", "noopener,noreferrer,width=1180,height=820");
    } else {
        window.open(target, "_blank", "noopener,noreferrer");
    }
}

function appHealthDotTone(state: string): "ok" | "warn" | "err" | "muted" {
    if (state === "online") return "ok";
    if (state === "degraded") return "warn";
    if (state === "offline") return "err";
    return "muted";
}

// ── Individual Widget Implementations ────────────────────────────────────────

function SearchBarWidget({ widget }: { widget: WidgetInstance }) {
    const [q, setQ] = useState("");
    const [activeChip, setActiveChip] = useState<SearchChip | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const { engines, defaultEngine } = useSearchEngines();

    const defaultPlaceholder =
        typeof widget.config.placeholder === "string" && widget.config.placeholder.trim()
            ? widget.config.placeholder
            : `Search ${defaultEngine?.name ?? "web"} or type a shortcut (e.g. ddg:, gh:)…`;

    const handleChange = (nextVal: string) => {
        if (!activeChip) {
            const matched = matchShortcutChip(nextVal, engines, false);
            if (matched) {
                setActiveChip(matched.chip);
                setQ(matched.rest);
                return;
            }
        }
        setQ(nextVal);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Backspace" && !q && activeChip) {
            e.preventDefault();
            setActiveChip(null);
        } else if (e.key === "Escape" && activeChip) {
            e.preventDefault();
            setActiveChip(null);
        }
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = q.trim();
        if (!trimmed) return;

        if (activeChip?.url) {
            window.open(formatSearchUrl(activeChip.url, trimmed), "_blank", "noopener,noreferrer");
            setQ("");
            setActiveChip(null);
            return;
        }

        if (/^https?:\/\//i.test(trimmed)) {
            window.open(trimmed, "_blank", "noopener,noreferrer");
            setQ("");
            return;
        }

        const matched = matchShortcutChip(trimmed, engines, false);
        if (matched?.chip.url && matched.rest) {
            window.open(formatSearchUrl(matched.chip.url, matched.rest), "_blank", "noopener,noreferrer");
            setQ("");
            return;
        }

        if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed)) {
            window.open(`https://${trimmed}`, "_blank", "noopener,noreferrer");
            setQ("");
            return;
        }

        const fallbackTemplate = defaultEngine?.url ?? "https://duckduckgo.com/?q=%s";
        window.open(formatSearchUrl(fallbackTemplate, trimmed), "_blank", "noopener,noreferrer");
        setQ("");
    };

    return (
        <div className="space-y-3 sm:space-y-2">
            <form onSubmit={handleSubmit} className="flex min-w-0 items-center gap-2">
                <div className="sentinel-search-shell flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-3.5 transition-all focus-within:bg-[var(--bg-subtle)] sm:h-11 sm:px-3">
                    <Search className="h-4.5 w-4.5 shrink-0 text-[var(--text-muted)] sm:h-4 sm:w-4" />
                    {activeChip && (
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] py-1 pr-2 pl-3 text-[13px] font-medium text-[var(--accent)] sm:py-0.5 sm:pr-1.5 sm:pl-2.5 sm:text-xs">
                            <span className="font-semibold">{activeChip.name}</span>
                            <span className="hidden font-mono text-[10px] opacity-75 sm:inline">
                                {activeChip.prefix}:
                            </span>
                            <button
                                type="button"
                                onClick={() => {
                                    setActiveChip(null);
                                    inputRef.current?.focus();
                                }}
                                aria-label={`Remove ${activeChip.name} shortcut`}
                                className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full hover:bg-[var(--accent)]/20 sm:h-4 sm:w-4"
                            >
                                <X className="h-3 w-3 sm:h-2.5 sm:w-2.5" />
                            </button>
                        </span>
                    )}
                    <input
                        ref={inputRef}
                        value={q}
                        onChange={(e) => handleChange(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={activeChip ? `Search ${activeChip.name}…` : defaultPlaceholder}
                        className="sentinel-bare-input h-full min-w-0 flex-1 bg-transparent text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] sm:text-[13.5px]"
                    />
                </div>
                <Button type="submit" variant="primary" className="h-12 shrink-0 px-5 sm:h-11 sm:px-4">
                    Go
                </Button>
            </form>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--text-muted)] sm:text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="hidden sm:inline">Shortcuts:</span>
                    {engines.map((eng) => {
                        const isSelected = activeChip?.prefix === eng.prefix;
                        return (
                            <button
                                key={eng.prefix}
                                type="button"
                                title={`${eng.name} — ${eng.url}`}
                                onClick={() => {
                                    setActiveChip({
                                        prefix: eng.prefix,
                                        name: eng.name,
                                        kind: "engine",
                                        url: eng.url,
                                    });
                                    inputRef.current?.focus();
                                }}
                                className={`min-h-[34px] cursor-pointer rounded-[var(--radius-sm)] px-2.5 py-1 font-mono text-[12.5px] transition-colors sm:min-h-0 sm:rounded sm:px-1.5 sm:py-0.5 sm:text-[10.5px] ${
                                    isSelected
                                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                }`}
                            >
                                {eng.prefix}:
                            </button>
                        );
                    })}
                </div>
                <Link
                    to="/system"
                    className="inline-flex min-h-[34px] shrink-0 items-center gap-1 text-[12.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--accent)] sm:min-h-0 sm:text-[11px]"
                >
                    <Settings2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" /> Customize
                </Link>
            </div>
        </div>
    );
}

function AppGridWidget({
    widget,
    mode,
    onRequestAddApp,
}: {
    widget: WidgetInstance;
    mode: "grid" | "favorites" | "recent" | "bookmarks";
    onRequestAddApp?: () => void;
}) {
    const { data: apps = [], isLoading } = useQuery(sentinelQueries.launcherApps(false));
    const maxItems = Number(widget.config.max_items ?? (mode === "grid" ? 16 : 10));
    const groupFilter = typeof widget.config.group_name === "string" ? widget.config.group_name.trim() : "";

    let filtered = apps;
    if (mode === "favorites" || widget.config.favorites_only === true) {
        filtered = filtered.filter((a) => a.favorite);
    } else if (mode === "recent") {
        filtered = [...filtered]
            .filter((a) => a.last_launched_at)
            .sort((a, b) => (b.last_launched_at ?? "").localeCompare(a.last_launched_at ?? ""));
    } else if (groupFilter) {
        filtered = filtered.filter((a) => (a.group_name ?? "").toLowerCase() === groupFilter.toLowerCase());
    }
    const visible = filtered.slice(0, maxItems);

    if (isLoading) {
        return <div className="text-xs text-[var(--text-muted)]">Loading apps…</div>;
    }
    if (visible.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center rounded-[var(--radius-md)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-4 py-7 text-center">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                    {mode === "recent" ? "No apps launched yet." : "No applications registered yet."}
                </span>
                <span className="mt-1 text-[11px] text-[var(--text-muted)]">
                    Site favicons are automatically inherited and cached when you add an app.
                </span>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                    {onRequestAddApp && (
                        <Button size="sm" variant="primary" onClick={onRequestAddApp}>
                            <Plus className="h-3.5 w-3.5" /> Add First App
                        </Button>
                    )}
                    <Link
                        to="/apps"
                        className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                        Manage Apps <ArrowUpRight className="h-3.5 w-3.5" />
                    </Link>
                </div>
            </div>
        );
    }

    if (mode === "bookmarks" || widget.presentation === "compact") {
        return (
            <div className="divide-y divide-[var(--border-subtle)]">
                {visible.map((app) => (
                    <a
                        key={app.id}
                        href={app.url}
                        target={app.open_mode === "same_tab" ? "_self" : "_blank"}
                        rel="noopener noreferrer"
                        onClick={(e) => {
                            if (app.open_mode === "popup") {
                                e.preventDefault();
                                launchAppUrl(app);
                            } else {
                                void api.recordAppLaunch(app.id).catch(() => undefined);
                            }
                        }}
                        className="flex min-h-[54px] w-full cursor-pointer items-center justify-between gap-2.5 py-3 text-left transition-colors hover:bg-[var(--bg-hover)] sm:min-h-0 sm:py-2.5"
                    >
                        <span className="flex min-w-0 items-center gap-3 sm:gap-2.5">
                            <AppIcon icon={app.icon} size="sm" fallbackName={app.name} />
                            <span className="min-w-0">
                                <span className="block truncate text-[15px] font-medium text-[var(--text-primary)] sm:text-xs">
                                    {app.name}
                                </span>
                                {app.description && (
                                    <span className="block truncate text-[13px] text-[var(--text-muted)] sm:text-[11px]">
                                        {app.description}
                                    </span>
                                )}
                            </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                            {app.health_check?.enabled && (
                                <StatusDot tone={appHealthDotTone(app.health_status.state)} />
                            )}
                            <ExternalLink className="h-4 w-4 text-[var(--text-muted)] sm:h-3 sm:w-3" />
                        </span>
                    </a>
                ))}
            </div>
        );
    }

    return (
        <div className="grid grid-cols-1 gap-3 sm:gap-2.5 @[380px]:grid-cols-2 @[580px]:grid-cols-3 @[860px]:grid-cols-4">
            {visible.map((app) => (
                <a
                    key={app.id}
                    href={app.url}
                    target={app.open_mode === "same_tab" ? "_self" : "_blank"}
                    rel="noopener noreferrer"
                    onClick={(e) => {
                        if (app.open_mode === "popup") {
                            e.preventDefault();
                            launchAppUrl(app);
                        } else {
                            void api.recordAppLaunch(app.id).catch(() => undefined);
                        }
                    }}
                    className="group relative flex min-h-[66px] min-w-0 cursor-pointer items-center gap-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 p-3.5 text-left transition-all duration-150 hover:-translate-y-[1px] hover:border-[var(--accent)]/80 hover:bg-[var(--bg-hover)]/80 hover:shadow-[var(--shadow-sm)] active:translate-y-0 active:scale-[0.985] sm:min-h-0 sm:gap-3 sm:p-3"
                >
                    <AppIcon icon={app.icon} size="md" fallbackName={app.name} />
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                            <span className="truncate text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-[13.5px]">
                                {app.name}
                            </span>
                            {app.health_check?.enabled && (
                                <StatusDot tone={appHealthDotTone(app.health_status.state)} />
                            )}
                        </div>
                        <div className="mt-0.5 truncate text-[13px] text-[var(--text-muted)] sm:text-[11.5px]">
                            {app.description || app.url.replace(/^https?:\/\//, "")}
                        </div>
                    </div>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-60 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--accent)] group-hover:opacity-100 sm:h-3.5 sm:w-3.5 sm:opacity-0" />
                </a>
            ))}
        </div>
    );
}

function ClockWidget({ widget }: { widget: WidgetInstance }) {
    const [now, setNow] = useState(() => new Date());
    const showSeconds = Boolean(widget.config.show_seconds);
    const secondaryTz = typeof widget.config.secondary_tz === "string" ? widget.config.secondary_tz : "UTC";

    useEffect(() => {
        const ms = showSeconds ? 1000 : 15_000;
        const id = window.setInterval(() => setNow(new Date()), ms);
        return () => window.clearInterval(id);
    }, [showSeconds]);

    const timeStr = now.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        ...(showSeconds ? { second: "2-digit" } : {}),
    });
    const dateStr = now.toLocaleDateString([], {
        weekday: "long",
        month: "short",
        day: "numeric",
    });
    let secondaryStr = "";
    try {
        secondaryStr = now.toLocaleTimeString([], {
            timeZone: secondaryTz,
            hour: "2-digit",
            minute: "2-digit",
        });
    } catch {
        secondaryStr = "";
    }

    const hour = now.getHours();
    const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

    return (
        <div className="flex min-w-0 items-center justify-between gap-3">
            <div className="min-w-0">
                <div className="hidden text-[11px] font-medium text-[var(--accent)] md:block">{greeting}</div>
                <div className="tabular-nums font-mono text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl @[280px]:text-3xl">
                    {timeStr}
                </div>
                <div className="mt-0.5 text-[12.5px] text-[var(--text-secondary)] sm:text-xs">{dateStr}</div>
            </div>
            {secondaryStr && (
                <div className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-right">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                        {secondaryTz}
                    </div>
                    <div className="tabular-nums font-mono text-[13px] font-medium text-[var(--text-primary)] sm:text-xs">
                        {secondaryStr}
                    </div>
                </div>
            )}
        </div>
    );
}

function WeatherWidget({ widget }: { widget: WidgetInstance }) {
    const hasCustomCoords =
        typeof widget.config.latitude === "number" &&
        typeof widget.config.longitude === "number" &&
        widget.config.latitude !== 40.7128;

    const { location, configured, data, isLoading, isError } = useLocalWeather(
        hasCustomCoords
            ? {
                  label: typeof widget.config.label === "string" ? widget.config.label : "Home",
                  latitude: Number(widget.config.latitude),
                  longitude: Number(widget.config.longitude),
                  unit: widget.config.unit === "C" ? "C" : "F",
              }
            : undefined,
    );

    if (!configured) {
        return (
            <div className="text-xs text-[var(--text-muted)]">
                Set your home city from the header weather button to show local forecasts.
            </div>
        );
    }

    if (isLoading) {
        return (
            <div className="space-y-2.5">
                <div className="sentinel-shimmer h-12 w-36 rounded-xl" />
                <div className="sentinel-shimmer h-14 w-full rounded-xl" />
            </div>
        );
    }
    if (isError || !data) {
        return <div className="text-xs text-[var(--text-muted)]">Weather offline ({location.label})</div>;
    }

    const cond = describeWmoCode(data.current.weatherCode);
    const today = data.daily[0];
    const windUnit = location.unit === "C" ? "km/h" : "mph";
    const windMph = location.unit === "C" ? data.current.windSpeed / 1.60934 : data.current.windSpeed;
    const isDayNow = data.current.isDay ?? true;

    return (
        <Link
            to="/weather"
            aria-label={`Open Weather & Radar for ${location.label}`}
            className="group relative block space-y-3 overflow-hidden rounded-2xl border border-[var(--border-subtle)]/55 bg-[var(--bg-subtle)]/25 p-3 no-underline outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
            <WeatherHeroAtmosphere
                weatherCode={data.current.weatherCode}
                isDay={isDayNow}
                windSpeedMph={windMph}
                variant="compact"
            />
            <div className="relative z-10 flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]">
                        {location.label}
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-2">
                        <span className="tabular-nums font-mono text-3xl font-bold leading-none text-[var(--text-primary)]">
                            {data.current.temperature}°{location.unit}
                        </span>
                        <span className="truncate text-[13px] font-semibold text-[var(--text-secondary)]">
                            {cond.label}
                        </span>
                    </div>
                    <div className="mt-1 text-[12px] text-[var(--text-muted)]">
                        Feels {data.current.apparentTemperature}°
                    </div>
                </div>
                <div className="shrink-0 space-y-1 text-right text-[12.5px] text-[var(--text-secondary)]">
                    {today && (
                        <div className="tabular-nums font-mono font-medium">
                            H {today.max}° · L {today.min}°
                        </div>
                    )}
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                        {data.current.humidity}% RH · {data.current.windSpeed} {windUnit}
                    </div>
                </div>
            </div>

            {data.daily.length > 1 && (
                <div className="relative z-10 grid grid-cols-4 gap-1.5 border-t border-[var(--border-subtle)]/60 pt-2.5">
                    {data.daily.slice(0, 4).map((d, idx) => {
                        const DayIcon = describeWmoCode(d.weatherCode).Icon;
                        const label =
                            idx === 0
                                ? "Today"
                                : new Date(`${d.date}T12:00:00`).toLocaleDateString([], {
                                      weekday: "short",
                                  });
                        return (
                            <div
                                key={d.date}
                                className="flex flex-col items-center rounded-xl bg-[var(--bg-subtle)]/65 py-1.5 text-center backdrop-blur-sm"
                            >
                                <span className="text-[10.5px] text-[var(--text-muted)]">{label}</span>
                                <DayIcon className="my-1 h-3.5 w-3.5 text-[var(--accent)]" />
                                <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                                    {d.max}°{" "}
                                    <span className="font-normal text-[var(--text-muted)]">{d.min}°</span>
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}
        </Link>
    );
}

function renderInlineMarkdown(text: string): ReactNode[] {
    const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return tokens.map((tok, i) => {
        if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
            return (
                <strong key={i} className="font-semibold text-[var(--text-primary)]">
                    {tok.slice(2, -2)}
                </strong>
            );
        }
        if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
            return (
                <code
                    key={i}
                    className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[11px] text-[var(--accent)]"
                >
                    {tok.slice(1, -1)}
                </code>
            );
        }
        return tok;
    });
}

function MarkdownNotesWidget({
    widget,
    onUpdateConfig,
}: {
    widget: WidgetInstance;
    onUpdateConfig?: (nextConfig: Record<string, unknown>) => void;
}) {
    const content = typeof widget.config.content === "string" ? widget.config.content : "";
    const [draft, setDraft] = useState(content);
    const [editing, setEditing] = useState(false);

    if (editing && onUpdateConfig) {
        return (
            <div className="space-y-2">
                <textarea
                    rows={5}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2 font-mono text-xs text-[var(--text-primary)]"
                />
                <div className="flex justify-end gap-1.5">
                    <Button size="sm" onClick={() => setEditing(false)}>
                        Cancel
                    </Button>
                    <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                            onUpdateConfig({ ...widget.config, content: draft });
                            setEditing(false);
                        }}
                    >
                        Save Note
                    </Button>
                </div>
            </div>
        );
    }

    const lines = content.split("\n");

    return (
        <div className="space-y-2.5 sm:space-y-2">
            <div className="space-y-2 text-[14.5px] leading-relaxed text-[var(--text-secondary)] sm:space-y-1.5 sm:text-xs">
                {content ? (
                    lines.map((line, idx) => {
                        const trimmed = line.trim();
                        if (!trimmed) return <div key={idx} className="h-1" />;
                        if (trimmed.startsWith("## ")) {
                            return (
                                <h4
                                    key={idx}
                                    className="text-[15px] font-semibold text-[var(--text-primary)] sm:text-[13px]"
                                >
                                    {renderInlineMarkdown(trimmed.slice(3))}
                                </h4>
                            );
                        }
                        if (trimmed.startsWith("# ")) {
                            return (
                                <h3
                                    key={idx}
                                    className="text-[16px] font-semibold text-[var(--text-primary)] sm:text-[14px]"
                                >
                                    {renderInlineMarkdown(trimmed.slice(2))}
                                </h3>
                            );
                        }
                        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                            return (
                                <div key={idx} className="flex items-start gap-2">
                                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] sm:mt-1.5" />
                                    <span className="min-w-0 flex-1 break-words">
                                        {renderInlineMarkdown(trimmed.slice(2))}
                                    </span>
                                </div>
                            );
                        }
                        return (
                            <p key={idx} className="break-words">
                                {renderInlineMarkdown(trimmed)}
                            </p>
                        );
                    })
                ) : (
                    <span className="text-[var(--text-muted)]">Tap edit to jot down personal notes.</span>
                )}
            </div>
            {onUpdateConfig && (
                <div className="flex justify-end">
                    <button
                        type="button"
                        onClick={() => {
                            setDraft(content);
                            setEditing(true);
                        }}
                        className="min-h-[36px] cursor-pointer px-1 text-[13.5px] font-medium text-[var(--accent)] hover:underline sm:min-h-0 sm:px-0 sm:text-[11px]"
                    >
                        Edit note
                    </button>
                </div>
            )}
        </div>
    );
}

function RssFeedWidget({ widget }: { widget: WidgetInstance }) {
    const queryClient = useQueryClient();
    const maxItems = Number(widget.config.max_items ?? 6);
    const unreadOnly = Boolean(widget.config.unread_only);
    const feedId =
        typeof widget.config.feed_id === "string" && widget.config.feed_id
            ? widget.config.feed_id
            : undefined;

    const { data: articles = [], isLoading } = useQuery(
        sentinelQueries.feedArticles({ feed_id: feedId, unread_only: unreadOnly, limit: maxItems }),
    );
    const refreshMut = useMutation({
        mutationFn: () => (feedId ? api.refreshFeed(feedId) : api.refreshAllFeeds()),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
            void queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
        },
    });

    if (isLoading) return <div className="text-xs text-[var(--text-muted)]">Loading articles…</div>;
    if (articles.length === 0) {
        return (
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                <span>No articles yet. Subscribe to feeds in RSS Reader.</span>
                <Link to="/reader" className="font-medium text-[var(--accent)] hover:underline">
                    Open Reader →
                </Link>
            </div>
        );
    }

    return (
        <div className="space-y-2">
            <div className="divide-y divide-[var(--border-subtle)]">
                {articles.map((a) => (
                    <div
                        key={a.id}
                        className="flex items-start justify-between gap-2.5 py-3 first:pt-0 sm:py-2"
                    >
                        <a
                            href={a.url ?? "#"}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                                if (!a.is_read) {
                                    void api.markArticleState(a.id, { is_read: true });
                                }
                            }}
                            className={`min-w-0 flex-1 text-[14.5px] leading-snug hover:text-[var(--accent)] sm:text-xs ${
                                a.is_read
                                    ? "text-[var(--text-muted)]"
                                    : "font-medium text-[var(--text-primary)]"
                            }`}
                        >
                            {a.title}
                        </a>
                        {a.published_at && (
                            <span className="shrink-0 font-mono text-[12px] text-[var(--text-muted)] sm:text-[10px]">
                                {new Date(a.published_at).toLocaleDateString([], {
                                    month: "short",
                                    day: "numeric",
                                })}
                            </span>
                        )}
                    </div>
                ))}
            </div>
            <div className="flex items-center justify-between pt-1 text-[13px] sm:text-[11px]">
                <Link
                    to="/reader"
                    className="min-h-[34px] inline-flex items-center font-medium text-[var(--accent)] hover:underline sm:min-h-0"
                >
                    Open full RSS Reader →
                </Link>
                <button
                    type="button"
                    onClick={() => refreshMut.mutate()}
                    disabled={refreshMut.isPending}
                    className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] sm:min-h-0 sm:gap-1"
                >
                    <RefreshCw
                        className={`h-3.5 w-3.5 sm:h-3 sm:w-3 ${refreshMut.isPending ? "animate-spin" : ""}`}
                    />
                    Refresh
                </button>
            </div>
        </div>
    );
}

function InfrastructureStatusWidget() {
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const healthy = resources.filter((r) => r.health === "healthy").length;
    const degraded = resources.filter((r) => r.health === "degraded").length;
    const offline = resources.filter((r) => r.health === "unreachable").length;
    const bridged = resources.filter((r) => r.apple_home_mode === "bridged_by_sentinel").length;
    const total = Math.max(1, resources.length);

    const stats = [
        { label: "Healthy", value: healthy, tone: "text-[var(--status-ok)]", dot: "ok" as const },
        { label: "HomeKit", value: bridged, tone: "text-[var(--accent)]", dot: "ok" as const },
        { label: "Degraded", value: degraded, tone: "text-[var(--status-warn)]", dot: "warn" as const },
        { label: "Offline", value: offline, tone: "text-[var(--status-err)]", dot: "err" as const },
    ];

    return (
        <div className="space-y-3.5">
            {resources.length > 0 && (
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                    {healthy > 0 && (
                        <div
                            style={{ width: `${(healthy / total) * 100}%` }}
                            className="bg-[var(--status-ok)] transition-all"
                        />
                    )}
                    {degraded > 0 && (
                        <div
                            style={{ width: `${(degraded / total) * 100}%` }}
                            className="bg-[var(--status-warn)] transition-all"
                        />
                    )}
                    {offline > 0 && (
                        <div
                            style={{ width: `${(offline / total) * 100}%` }}
                            className="bg-[var(--status-err)] transition-all"
                        />
                    )}
                </div>
            )}
            <div className="grid grid-cols-2 gap-2.5">
                {stats.map((s) => (
                    <div
                        key={s.label}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/65 px-3.5 py-2.5"
                    >
                        <span className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--text-secondary)]">
                            <StatusDot tone={s.value > 0 ? s.dot : "muted"} />
                            <span className="whitespace-nowrap">{s.label}</span>
                        </span>
                        <span className={`font-mono text-[20px] font-semibold tabular-nums ${s.tone}`}>
                            {s.value}
                        </span>
                    </div>
                ))}
            </div>
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)]/60 pt-2.5 text-[12.5px]">
                <Link to="/overview" className="font-medium text-[var(--accent)] hover:underline">
                    Command Center →
                </Link>
                <Link to="/homekit" className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                    HomeKit Bridge
                </Link>
            </div>
        </div>
    );
}

function ServiceHealthWidget() {
    const queryClient = useQueryClient();
    const { data: apps = [] } = useQuery(sentinelQueries.launcherApps(false));
    const monitored = apps.filter((a) => a.health_check?.enabled);

    const probeMut = useMutation({
        mutationFn: (id: string) => api.checkAppHealthNow(id),
        onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["launcher-apps"] }),
    });

    if (monitored.length === 0) {
        return (
            <div className="text-xs text-[var(--text-muted)]">
                No opt-in HTTP/TCP health monitors configured. Enable monitoring on any app in{" "}
                <Link to="/apps" className="text-[var(--accent)] hover:underline">
                    Apps & Bookmarks
                </Link>
                .
            </div>
        );
    }

    return (
        <div className="divide-y divide-[var(--border-subtle)]">
            {monitored.map((app) => (
                <div key={app.id} className="flex items-center justify-between gap-2 py-2 first:pt-0">
                    <span className="flex min-w-0 items-center gap-2">
                        <StatusDot tone={appHealthDotTone(app.health_status.state)} />
                        <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                            {app.name}
                        </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-[var(--text-muted)]">
                        {app.health_status.latency_ms != null && (
                            <span>{app.health_status.latency_ms}ms</span>
                        )}
                        <button
                            type="button"
                            onClick={() => probeMut.mutate(app.id)}
                            className="cursor-pointer rounded p-1 hover:bg-[var(--bg-hover)]"
                            title="Probe now"
                        >
                            <RefreshCw className="h-3 w-3" />
                        </button>
                    </span>
                </div>
            ))}
        </div>
    );
}

function RuntimeHealthWidget() {
    const { data: runtime } = useQuery(sentinelQueries.runtimeIntrospection());
    if (!runtime) return <div className="text-xs text-[var(--text-muted)]">Loading runtime…</div>;
    const running = runtime.supervised_tasks.filter((t) => t.state === "running").length;

    return (
        <div className="space-y-2.5 text-xs">
            <div className="grid grid-cols-3 gap-2">
                <div className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] p-2">
                    <div className="text-[10px] uppercase text-[var(--text-muted)]">Tasks</div>
                    <div className="font-mono font-semibold text-[var(--status-ok)]">
                        {running}/{runtime.supervised_tasks.length}
                    </div>
                </div>
                <div className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] p-2">
                    <div className="text-[10px] uppercase text-[var(--text-muted)]">WS Clients</div>
                    <div className="font-mono font-semibold">{runtime.active_ws_connections}</div>
                </div>
                <div className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] p-2">
                    <div className="text-[10px] uppercase text-[var(--text-muted)]">Cmd P95</div>
                    <div className="font-mono font-semibold">
                        {Math.round(runtime.command_latency.p95_ms)}ms
                    </div>
                </div>
            </div>
            <Link
                to="/runtime"
                className="inline-block text-[11px] font-medium text-[var(--accent)] hover:underline"
            >
                Runtime Introspection →
            </Link>
        </div>
    );
}

function CameraPreviewsWidget({ widget }: { widget: WidgetInstance }) {
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const [lensByCam, setLensByCam] = useState<Record<string, CameraLens>>({});
    const maxCams = Number(widget.config.max_cameras ?? 4);
    const rawCameras = resources.filter((r) => r.kind === "camera" || r.kind === "doorbell");
    const { orderedCameras } = useCameraOrder(rawCameras);
    const cameras = orderedCameras.slice(0, maxCams);

    if (cameras.length === 0) {
        return <div className="text-xs text-[var(--text-muted)]">No cameras connected.</div>;
    }

    return (
        <div className="space-y-3">
            <div className={`grid gap-2 ${cameras.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
                {cameras.map((cam) => {
                    const state = (cam.state ?? {}) as Record<string, unknown>;
                    const meta = (cam.metadata ?? {}) as Record<string, unknown>;
                    const hasPkg =
                        state.has_package_camera === true ||
                        meta.has_package_camera === true ||
                        (cam.model ?? "").toLowerCase().includes("doorbell pro");
                    const activeLens: CameraLens = hasPkg ? (lensByCam[cam.id] ?? "main") : "main";
                    const pipLens: CameraLens = activeLens === "main" ? "package" : "main";

                    return (
                        <div
                            key={cam.id}
                            className="group relative overflow-hidden rounded-xl bg-black ring-1 ring-white/10 transition-all hover:ring-[var(--accent)]/60"
                        >
                            <Link to="/security" className="block">
                                <SmoothCameraSnapshot
                                    cameraId={cam.id}
                                    lens={activeLens}
                                    alt={cam.name}
                                    refreshIntervalMs={12_000}
                                    className="transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/85 via-black/35 to-transparent px-2.5 pt-5 pb-1.5 text-[11.5px] text-white">
                                    <span
                                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                            cam.health === "healthy"
                                                ? "bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]"
                                                : "bg-[var(--status-err)]"
                                        }`}
                                    />
                                    <span className="truncate pr-14 font-medium drop-shadow">
                                        {cam.name}
                                        {activeLens === "package" ? " · Pkg" : ""}
                                    </span>
                                </div>
                            </Link>

                            {hasPkg && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setLensByCam((prev) => ({
                                            ...prev,
                                            [cam.id]: prev[cam.id] === "package" ? "main" : "package",
                                        }));
                                    }}
                                    title={
                                        pipLens === "package"
                                            ? "Swap to Package Camera"
                                            : "Swap to Main Camera"
                                    }
                                    aria-label={`Swap ${cam.name} lens`}
                                    className="absolute right-1.5 bottom-1.5 z-10 w-[30%] min-w-[54px] max-w-[84px] cursor-pointer overflow-hidden rounded-lg border border-white/25 bg-black/85 shadow-[0_6px_16px_rgba(0,0,0,0.75)] transition-all hover:scale-[1.05] hover:border-[var(--accent)] active:scale-95"
                                >
                                    <SmoothCameraSnapshot
                                        cameraId={cam.id}
                                        lens={pipLens}
                                        alt={`${cam.name} ${pipLens} preview`}
                                        refreshIntervalMs={12_000}
                                        aspectClassName="aspect-[4/3]"
                                    />
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)]/60 pt-2.5 text-[12.5px]">
                <Link to="/security" className="font-medium text-[var(--accent)] hover:underline">
                    Live H.264 &amp; Timeline →
                </Link>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {cameras.length} online
                </span>
            </div>
        </div>
    );
}

function RecentEventsWidget({ widget }: { widget: WidgetInstance }) {
    const maxItems = Number(widget.config.max_items ?? 6);
    const { data: events = [] } = useQuery(sentinelQueries.events(20));
    const slice = events.slice(0, maxItems);

    if (slice.length === 0) {
        return <div className="text-xs text-[var(--text-muted)]">No recent events.</div>;
    }

    return (
        <div className="divide-y divide-[var(--border-subtle)] text-xs">
            {slice.map((ev) => (
                <div key={ev.id} className="flex items-center justify-between gap-2 py-1.5 first:pt-0">
                    <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                        {ev.event_type}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                        {new Date(ev.timestamp).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                        })}
                    </span>
                </div>
            ))}
        </div>
    );
}

function AutomationsShortcutsWidget({ widget }: { widget: WidgetInstance }) {
    const maxItems = Number(widget.config.max_items ?? 6);
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const [lastMsg, setLastMsg] = useState<string | null>(null);

    const triggerMut = useMutation({
        mutationFn: (id: string) =>
            api.executeCommand({ command_name: "automation.trigger", input: { automation_id: id } }),
        onSuccess: () => setLastMsg("Automation triggered"),
        onError: (err) => setLastMsg(err instanceof Error ? err.message : "Trigger failed"),
    });

    const visible = automations.filter((a) => a.enabled).slice(0, maxItems);
    if (visible.length === 0) {
        return (
            <div className="text-xs text-[var(--text-muted)]">
                No enabled automations.{" "}
                <Link to="/automations" className="text-[var(--accent)] hover:underline">
                    Create rule →
                </Link>
            </div>
        );
    }

    return (
        <div className="space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:gap-1.5 @[320px]:grid-cols-2">
                {visible.map((auto) => (
                    <button
                        key={auto.id}
                        type="button"
                        disabled={triggerMut.isPending}
                        onClick={() => triggerMut.mutate(auto.id)}
                        className="flex min-h-[46px] cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-left text-[14px] hover:border-[var(--accent)] sm:min-h-0 sm:px-2.5 sm:py-2 sm:text-xs"
                    >
                        <span className="truncate font-medium text-[var(--text-primary)]">{auto.name}</span>
                        <Play className="h-4 w-4 shrink-0 text-[var(--accent)] sm:h-3.5 sm:w-3.5" />
                    </button>
                ))}
            </div>
            {lastMsg && <div className="text-[12.5px] text-[var(--status-ok)] sm:text-[11px]">{lastMsg}</div>}
        </div>
    );
}

function HouseOverviewWidget() {
    const { data: overview, isLoading } = useQuery(sentinelQueries.houseOverview());

    if (isLoading) {
        return <div className="text-xs text-[var(--text-muted)]">Loading House summary…</div>;
    }
    if (!overview) {
        return (
            <div className="text-xs text-[var(--text-muted)]">
                House registry unavailable.{" "}
                <Link to="/house" className="text-[var(--accent)] hover:underline">
                    Open House →
                </Link>
            </div>
        );
    }

    return (
        <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
                <Link
                    to="/house"
                    className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-2.5 hover:border-[var(--accent)]"
                >
                    <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                        Assets
                    </div>
                    <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                        {overview.total_assets}
                    </div>
                </Link>
                <Link
                    to="/house/electrical"
                    className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-2.5 hover:border-[var(--accent)]"
                >
                    <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                        Circuits
                    </div>
                    <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                        {overview.total_circuits}
                    </div>
                </Link>
                <Link
                    to="/house"
                    className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-2.5 hover:border-[var(--accent)]"
                >
                    <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                        Verify
                    </div>
                    <div className="mt-1 font-mono text-lg font-semibold text-[var(--status-warn)]">
                        {overview.open_questions_count}
                    </div>
                </Link>
            </div>

            <div className="grid grid-cols-1 gap-1.5 @[340px]:grid-cols-2">
                {overview.systems.map((s) => (
                    <Link
                        key={s.system.id}
                        to="/house"
                        className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 hover:border-[var(--accent)]"
                    >
                        <span className="truncate font-medium text-[var(--text-primary)]">
                            {s.system.name}
                        </span>
                        <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                                {s.asset_count}
                            </span>
                            {s.needs_verification_count > 0 && (
                                <Badge tone="warn">{s.needs_verification_count}?</Badge>
                            )}
                        </div>
                    </Link>
                ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[11px]">
                <Link to="/house/manuals" className="text-[var(--accent)] hover:underline">
                    {overview.archived_pdf_count} PDFs • {overview.reference_link_count} links
                </Link>
                <Link to="/house" className="font-medium text-[var(--accent)] hover:underline">
                    Open House Registry →
                </Link>
            </div>
        </div>
    );
}

export function renderWidgetBody(
    widget: WidgetInstance,
    onUpdateConfig?: (nextConfig: Record<string, unknown>) => void,
    onRequestAddApp?: () => void,
): ReactNode {
    switch (widget.widget_type) {
        case "quick_controls":
            return <QuickControlsWidget widget={widget} onUpdateConfig={onUpdateConfig} />;
        case "daily_briefing":
            return <DailyBriefingWidget />;
        case "workspace_brand":
            return <WorkspaceBrandWidget widget={widget} />;
        case "flip_calendar":
            return <FlipCalendarWidget widget={widget} />;
        case "house_overview":
            return <HouseOverviewWidget />;
        case "climate_control":
            return <ClimateControlWidget />;
        case "lights_control":
            return <LightsControlWidget />;
        case "appliances_status":
            return <AppliancesStatusWidget />;
        case "smart_outlets":
            return <SmartOutletsWidget />;
        case "network_status":
            return <NetworkStatusWidget />;
        case "search_bar":
            return <SearchBarWidget widget={widget} />;
        case "app_grid":
        case "app_list":
            return <AppGridWidget widget={widget} mode="grid" onRequestAddApp={onRequestAddApp} />;
        case "favorites":
            return <AppGridWidget widget={widget} mode="favorites" onRequestAddApp={onRequestAddApp} />;
        case "recent_apps":
            return <AppGridWidget widget={widget} mode="recent" onRequestAddApp={onRequestAddApp} />;
        case "bookmarks":
            return <AppGridWidget widget={widget} mode="bookmarks" onRequestAddApp={onRequestAddApp} />;
        case "clock":
            return <ClockWidget widget={widget} />;
        case "weather":
            return <WeatherWidget widget={widget} />;
        case "markdown_notes":
            return <MarkdownNotesWidget widget={widget} onUpdateConfig={onUpdateConfig} />;
        case "rss_feed":
            return <RssFeedWidget widget={widget} />;
        case "infrastructure_status":
            return <InfrastructureStatusWidget />;
        case "service_health":
            return <ServiceHealthWidget />;
        case "runtime_health":
            return <RuntimeHealthWidget />;
        case "camera_previews":
            return <CameraPreviewsWidget widget={widget} />;
        case "recent_events":
            return <RecentEventsWidget widget={widget} />;
        case "automations_shortcuts":
        case "command_shortcuts":
            return <AutomationsShortcutsWidget widget={widget} />;
        default:
            return (
                <div className="text-xs text-[var(--text-muted)]">
                    Unknown widget type: <code className="font-mono">{widget.widget_type}</code>
                </div>
            );
    }
}
