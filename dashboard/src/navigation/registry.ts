import {
    Activity,
    AppWindow,
    BarChart3,
    BookOpen,
    Bot,
    Box,
    Camera,
    CloudSun,
    Compass,
    Cpu,
    FlaskConical,
    FolderTree,
    Gauge,
    Home,
    House,
    LayoutGrid,
    Lightbulb,
    Network,
    Palette,
    Plug,
    PlugZap,
    Radio,
    Rss,
    Server,
    ShieldCheck,
    Sparkles,
    Thermometer,
    Users,
    Workflow,
    Zap,
    type LucideIcon,
} from "lucide-react";

export type NavGroup = "home" | "rooms_systems" | "house_network" | "system_admin";

export interface NavItem {
    id: string;
    path: string;
    label: string;
    shortLabel: string;
    group: NavGroup;
    icon: LucideIcon;
    description: string;
    shortcutHint?: string;
    mobilePrimary?: boolean;
    dockable?: boolean;
    isSubRoute?: boolean;
    devOnly?: boolean;
}

export const NAV_GROUPS: Array<{ key: NavGroup; title: string }> = [
    { key: "home", title: "Home" },
    { key: "rooms_systems", title: "Rooms & Systems" },
    { key: "house_network", title: "House & Network" },
    { key: "system_admin", title: "System & Admin" },
];

export const NAV_ITEMS: NavItem[] = [
    // Group 1 — Home
    {
        id: "launcher",
        path: "/",
        label: "Home",
        shortLabel: "Home",
        group: "home",
        icon: Compass,
        description: "Personal launcher, customizable workspaces, widgets, and quick entry point",
        shortcutHint: "⌥1",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "house-twin",
        path: "/house/twin",
        label: "3D House",
        shortLabel: "3D House",
        group: "home",
        icon: Box,
        description:
            "Interactive 3D Digital Twin with live cameras, smart lights, Wi-Fi coverage & motion replay",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "assistant",
        path: "/assistant",
        label: "Sentinel AI",
        shortLabel: "AI",
        group: "home",
        icon: Sparkles,
        description: "Agentic home assistant with live tool execution, learned habits & model profiles",
        shortcutHint: "⌘J",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "reader",
        path: "/reader",
        label: "RSS Reader",
        shortLabel: "Reader",
        group: "home",
        icon: Rss,
        description: "Native RSS & Atom aggregator, unread queue, saved articles, and OPML sync",
        shortcutHint: "⌥3",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "apps",
        path: "/apps",
        label: "Apps & Bookmarks",
        shortLabel: "Apps",
        group: "home",
        icon: AppWindow,
        description: "Manage self-hosted apps, bookmarks, icons, health probes, and browser imports",
        shortcutHint: "⌥2",
    },

    // Group 2 — Rooms & Systems
    {
        id: "security",
        path: "/security",
        label: "Cameras",
        shortLabel: "Cameras",
        group: "rooms_systems",
        icon: Camera,
        description: "Cameras, doorbells, live HD streams, snapshots, and detections",
        shortcutHint: "⌥6",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "lights",
        path: "/lights",
        label: "Lights",
        shortLabel: "Lights",
        group: "rooms_systems",
        icon: Lightbulb,
        description: "Local Philips Hue rooms, individual lamps, smooth dimmers, colors, and scenes",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "climate",
        path: "/climate",
        label: "Climate",
        shortLabel: "Climate",
        group: "rooms_systems",
        icon: Thermometer,
        description: "Local Ecobee thermostats, circular temperature dials, modes, and room sensors",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "appliances",
        path: "/appliances",
        label: "Devices & Hatch",
        shortLabel: "Devices",
        group: "rooms_systems",
        icon: PlugZap,
        description: "Air purifiers, dehumidifiers, smart plugs, and connected appliances",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "weather",
        path: "/weather",
        label: "Weather",
        shortLabel: "Weather",
        group: "rooms_systems",
        icon: CloudSun,
        description:
            "Full-screen NOAA NEXRAD Doppler radar, 10-day forecast, AQI, alerts & local weather station",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "radar",
        path: "/radar",
        label: "Live Radar",
        shortLabel: "Radar",
        group: "rooms_systems",
        icon: Radio,
        description:
            "Dedicated full-screen NOAA NEXRAD + HRRR future forecast radar, wind streamlines, warnings & overlays",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "stats",
        path: "/stats",
        label: "Home Stats",
        shortLabel: "Stats",
        group: "rooms_systems",
        icon: BarChart3,
        description: "Household pulse, deep telemetry analytics, and Annual Home Wrapped",
        mobilePrimary: true,
        dockable: true,
    },

    // Group 3 — House & Network
    {
        id: "house",
        path: "/house",
        label: "House Registry",
        shortLabel: "House",
        group: "house_network",
        icon: House,
        description: "Equipment registry across Electrical, HVAC, Water, Septic, and Network systems",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "runbook",
        path: "/runbook",
        label: "Runbook",
        shortLabel: "Runbook",
        group: "house_network",
        icon: BookOpen,
        description: "Live Markdown infrastructure runbook, wiki editor, and NAS-backed diagrams",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "telemetry",
        path: "/telemetry",
        label: "Telemetry",
        shortLabel: "Telemetry",
        group: "house_network",
        icon: Gauge,
        description: "Live Prometheus host CPU/RAM, UniFi Wi-Fi 7 & PoE, UPS power, and Grafana drill-downs",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "house-electrical",
        path: "/house/electrical",
        label: "Electrical Panel",
        shortLabel: "Breakers",
        group: "house_network",
        icon: Zap,
        description: "Breaker panel schedules, two-pole circuits, and load verification notes",
        isSubRoute: true,
    },
    {
        id: "house-manuals",
        path: "/house/manuals",
        label: "Manuals & Service",
        shortLabel: "Manuals",
        group: "house_network",
        icon: BookOpen,
        description: "Archived manufacturer PDFs with page search, service logs, and maintenance tasks",
        isSubRoute: true,
    },
    {
        id: "spaces",
        path: "/spaces",
        label: "Spaces & Rooms",
        shortLabel: "Spaces",
        group: "house_network",
        icon: FolderTree,
        description: "Rooms, floors, buildings, networks, and resource relationships",
    },
    {
        id: "automations",
        path: "/automations",
        label: "Automations",
        shortLabel: "Rules",
        group: "house_network",
        icon: Workflow,
        description: "Canonical command automations, dry-run validation, and run history",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "network",
        path: "/network",
        label: "Network",
        shortLabel: "Network",
        group: "house_network",
        icon: Network,
        description: "UniFi OS live LAN topology, PoE switches, Wi-Fi APs, WAN health, and clients",
        mobilePrimary: true,
        dockable: true,
    },
    {
        id: "overview",
        path: "/overview",
        label: "Command Center",
        shortLabel: "Overview",
        group: "house_network",
        icon: LayoutGrid,
        description: "Household operational state, Apple Home coverage, and live health",
        shortcutHint: "⌥5",
    },
    {
        id: "resources",
        path: "/resources",
        label: "All Devices",
        shortLabel: "Devices",
        group: "house_network",
        icon: Server,
        description: "Complete searchable list of discovered cameras, lights, sensors, and hubs",
    },

    // Group 4 — System & Admin
    {
        id: "integrations",
        path: "/integrations",
        label: "Integrations",
        shortLabel: "Providers",
        group: "system_admin",
        icon: Plug,
        description: "Connect UniFi, Ecobee, Hue, and local smart home providers",
    },
    {
        id: "homekit",
        path: "/homekit",
        label: "Apple Home",
        shortLabel: "HomeKit",
        group: "system_admin",
        icon: Home,
        description: "Native HAP-IP bridge pairing, QR setup, and selective publication",
    },
    {
        id: "trust",
        path: "/trust",
        label: "Firewall & Trust",
        shortLabel: "Firewall",
        group: "system_admin",
        icon: ShieldCheck,
        description: "Device trust, quarantine controls, vault encryption, and local port usage",
        dockable: true,
    },
    {
        id: "ai-api",
        path: "/ai-api",
        label: "AI & API",
        shortLabel: "MCP/API",
        group: "system_admin",
        icon: Bot,
        description: "Connect Claude/Cursor over MCP, manage API tokens, and browse commands",
    },
    {
        id: "activity",
        path: "/activity",
        label: "Activity Log",
        shortLabel: "Activity",
        group: "system_admin",
        icon: Activity,
        description: "Recent household events, alerts, and command history",
    },
    {
        id: "runtime",
        path: "/runtime",
        label: "System Health",
        shortLabel: "Health",
        group: "system_admin",
        icon: Cpu,
        description: "Server uptime, live connections, memory usage, and background workers",
    },
    {
        id: "themes",
        path: "/themes",
        label: "Appearance",
        shortLabel: "Themes",
        group: "system_admin",
        icon: Palette,
        description: "30+ IDE & terminal themes, live token editor, contrast checks, and typography",
        shortcutHint: "⌥4",
    },
    {
        id: "system",
        path: "/system",
        label: "People & Settings",
        shortLabel: "Settings",
        group: "system_admin",
        icon: Users,
        description: "Household users, NAS backups, iOS Shortcuts, and system preferences",
    },
    {
        id: "lab",
        path: "/lab",
        label: "Design Lab",
        shortLabel: "Lab",
        group: "system_admin",
        icon: FlaskConical,
        description: "Development-only component, theme, dnd-kit, and responsive laboratory",
        devOnly: true,
    },
];

export function getVisibleNavItems(): NavItem[] {
    return NAV_ITEMS.filter((item) => !item.devOnly || import.meta.env.DEV);
}

const FAVORITES_KEY = "sentinel.nav.favorites";
const RECENTS_KEY = "sentinel.nav.recents";
const RECENT_DEST_KEY = "sentinel.nav.recent_destinations";

export function readFavorites(): string[] {
    try {
        const raw = localStorage.getItem(FAVORITES_KEY);
        return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
        return [];
    }
}

export function toggleFavoriteResource(id: string): string[] {
    const current = readFavorites();
    const next = current.includes(id) ? current.filter((x) => x !== id) : [id, ...current].slice(0, 12);
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
    return next;
}

export function recordRecentResource(id: string, name: string): void {
    try {
        const raw = localStorage.getItem(RECENTS_KEY);
        const list = raw ? (JSON.parse(raw) as Array<{ id: string; name: string }>) : [];
        const next = [{ id, name }, ...list.filter((r) => r.id !== id)].slice(0, 6);
        localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
    } catch {
        // ignore storage errors
    }
}

export function readRecentResources(): Array<{ id: string; name: string }> {
    try {
        const raw = localStorage.getItem(RECENTS_KEY);
        return raw ? (JSON.parse(raw) as Array<{ id: string; name: string }>) : [];
    } catch {
        return [];
    }
}

export function recordRecentDestination(path: string, label: string): void {
    try {
        const raw = localStorage.getItem(RECENT_DEST_KEY);
        const list = raw ? (JSON.parse(raw) as Array<{ path: string; label: string }>) : [];
        const next = [{ path, label }, ...list.filter((d) => d.path !== path)].slice(0, 8);
        localStorage.setItem(RECENT_DEST_KEY, JSON.stringify(next));
    } catch {
        // ignore
    }
}

export function readRecentDestinations(): Array<{ path: string; label: string }> {
    try {
        const raw = localStorage.getItem(RECENT_DEST_KEY);
        return raw ? (JSON.parse(raw) as Array<{ path: string; label: string }>) : [];
    } catch {
        return [];
    }
}
