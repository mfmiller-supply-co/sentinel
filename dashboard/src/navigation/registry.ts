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
    Workflow,
    Zap,
    type LucideIcon,
} from "lucide-react";

export type NavGroup = "workspace" | "operations" | "infrastructure" | "governance";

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
    devOnly?: boolean;
}

export const NAV_GROUPS: Array<{ key: NavGroup; title: string }> = [
    { key: "workspace", title: "Home" },
    { key: "operations", title: "Rooms & Systems" },
    { key: "infrastructure", title: "Connections" },
    { key: "governance", title: "Settings" },
];

export const NAV_ITEMS: NavItem[] = [
    {
        id: "launcher",
        path: "/",
        label: "Home",
        shortLabel: "Home",
        group: "workspace",
        icon: Compass,
        description: "Personal launcher, customizable workspaces, widgets, and quick entry point",
        shortcutHint: "G H",
        mobilePrimary: true,
    },
    {
        id: "apps",
        path: "/apps",
        label: "Apps & Bookmarks",
        shortLabel: "Apps",
        group: "workspace",
        icon: AppWindow,
        description: "Manage self-hosted apps, bookmarks, icons, health probes, and browser imports",
        shortcutHint: "G A",
    },
    {
        id: "assistant",
        path: "/assistant",
        label: "Sentinel AI",
        shortLabel: "AI",
        group: "workspace",
        icon: Sparkles,
        description: "Agentic home assistant with live tool execution, learned habits & model profiles",
        shortcutHint: "⌘J",
        mobilePrimary: true,
    },
    {
        id: "reader",
        path: "/reader",
        label: "RSS Reader",
        shortLabel: "Feeds",
        group: "workspace",
        icon: Rss,
        description: "Native RSS & Atom aggregator, unread queue, saved articles, and OPML sync",
        shortcutHint: "G F",
    },
    {
        id: "themes",
        path: "/themes",
        label: "Theme Studio",
        shortLabel: "Themes",
        group: "workspace",
        icon: Palette,
        description: "30+ IDE & terminal themes, live token editor, contrast checks, and typography",
        shortcutHint: "G T",
    },
    {
        id: "house",
        path: "/house",
        label: "House Registry",
        shortLabel: "House",
        group: "operations",
        icon: House,
        description: "Equipment registry across Electrical, HVAC, Water, Septic, and Network systems",
        shortcutHint: "G U",
    },
    {
        id: "house-twin",
        path: "/house/twin",
        label: "3D House",
        shortLabel: "3D House",
        group: "workspace",
        icon: Box,
        description:
            "Interactive 3D Digital Twin with live cameras, smart lights, Wi-Fi coverage & motion replay",
        shortcutHint: "G 3",
        mobilePrimary: true,
    },
    {
        id: "stats",
        path: "/stats",
        label: "Home Stats",
        shortLabel: "Stats",
        group: "operations",
        icon: BarChart3,
        description: "Household pulse, deep telemetry analytics, and Annual Home Wrapped",
        shortcutHint: "G Y",
    },
    {
        id: "house-electrical",
        path: "/house/electrical",
        label: "Electrical Panel",
        shortLabel: "Breakers",
        group: "operations",
        icon: Zap,
        description: "Breaker panel schedules, two-pole circuits, and load verification notes",
    },
    {
        id: "house-manuals",
        path: "/house/manuals",
        label: "Manuals & Service",
        shortLabel: "Manuals",
        group: "operations",
        icon: BookOpen,
        description: "Archived manufacturer PDFs with page search, service logs, and maintenance tasks",
    },
    {
        id: "overview",
        path: "/overview",
        label: "Command Center",
        shortLabel: "Overview",
        group: "operations",
        icon: LayoutGrid,
        description: "Household operational state, Apple Home coverage, and live health",
        shortcutHint: "G O",
    },
    {
        id: "resources",
        path: "/resources",
        label: "All Devices",
        shortLabel: "Inventory",
        group: "operations",
        icon: Box,
        description: "Complete searchable list of discovered cameras, lights, sensors, and hubs",
        shortcutHint: "G R",
    },
    {
        id: "spaces",
        path: "/spaces",
        label: "Spaces",
        shortLabel: "Spaces",
        group: "operations",
        icon: FolderTree,
        description: "Rooms, floors, buildings, networks, and resource relationships",
    },
    {
        id: "security",
        path: "/security",
        label: "Cameras",
        shortLabel: "Cameras",
        group: "operations",
        icon: Camera,
        description: "Cameras, doorbells, live HD streams, snapshots, and detections",
        shortcutHint: "G S",
        mobilePrimary: true,
    },
    {
        id: "climate",
        path: "/climate",
        label: "Climate",
        shortLabel: "Climate",
        group: "operations",
        icon: Thermometer,
        description: "Local Ecobee thermostats, circular temperature dials, modes, and room sensors",
        shortcutHint: "G C",
        mobilePrimary: true,
    },
    {
        id: "weather",
        path: "/weather",
        label: "Weather",
        shortLabel: "Weather",
        group: "operations",
        icon: CloudSun,
        description:
            "Full-screen NOAA NEXRAD Doppler radar, 10-day forecast, AQI, alerts & local weather station",
        shortcutHint: "G W",
        mobilePrimary: true,
    },
    {
        id: "radar",
        path: "/radar",
        label: "Radar",
        shortLabel: "Radar",
        group: "operations",
        icon: Radio,
        description:
            "Dedicated full-screen NOAA NEXRAD + HRRR future forecast radar, wind streamlines, warnings & overlays",
        shortcutHint: "G R",
        mobilePrimary: true,
    },
    {
        id: "lights",
        path: "/lights",
        label: "Lights",
        shortLabel: "Lights",
        group: "operations",
        icon: Lightbulb,
        description: "Local Philips Hue rooms, individual lamps, smooth dimmers, colors, and scenes",
        shortcutHint: "G L",
        mobilePrimary: true,
    },
    {
        id: "appliances",
        path: "/appliances",
        label: "Devices",
        shortLabel: "Devices",
        group: "operations",
        icon: PlugZap,
        description: "Air purifiers, dehumidifiers, smart plugs, and connected appliances",
        shortcutHint: "G P",
        mobilePrimary: true,
    },
    {
        id: "network",
        path: "/network",
        label: "Network",
        shortLabel: "Network",
        group: "operations",
        icon: Network,
        description: "UniFi OS live LAN topology, PoE switches, Wi-Fi APs, WAN health, and clients",
        shortcutHint: "G N",
    },
    {
        id: "activity",
        path: "/activity",
        label: "Activity Log",
        shortLabel: "Activity",
        group: "operations",
        icon: Activity,
        description: "Recent household events, alerts, and command history",
    },
    {
        id: "integrations",
        path: "/integrations",
        label: "Integrations",
        shortLabel: "Providers",
        group: "infrastructure",
        icon: Plug,
        description: "Connect UniFi, Ecobee, Hue, and local smart home providers",
    },
    {
        id: "homekit",
        path: "/homekit",
        label: "Apple Home",
        shortLabel: "HomeKit",
        group: "infrastructure",
        icon: Home,
        description: "Native HAP-IP bridge pairing, QR setup, and selective publication",
    },
    {
        id: "automations",
        path: "/automations",
        label: "Automations",
        shortLabel: "Rules",
        group: "infrastructure",
        icon: Workflow,
        description: "Canonical command automations, dry-run validation, and run history",
    },
    {
        id: "runtime",
        path: "/runtime",
        label: "System Health",
        shortLabel: "Health",
        group: "infrastructure",
        icon: Cpu,
        description: "Server uptime, live connections, memory usage, and background workers",
    },
    {
        id: "trust",
        path: "/trust",
        label: "Security & Access",
        shortLabel: "Security",
        group: "governance",
        icon: ShieldCheck,
        description: "Device trust, quarantine controls, vault encryption, and local port usage",
    },
    {
        id: "ai-api",
        path: "/ai-api",
        label: "AI & API",
        shortLabel: "MCP/API",
        group: "governance",
        icon: Bot,
        description: "Connect Claude/Cursor over MCP, manage API tokens, and browse commands",
    },
    {
        id: "system",
        path: "/system",
        label: "Settings",
        shortLabel: "Settings",
        group: "governance",
        icon: Server,
        description: "Household users, NAS backups, themes, and system preferences",
    },
    {
        id: "lab",
        path: "/lab",
        label: "Design Lab",
        shortLabel: "Lab",
        group: "governance",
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
