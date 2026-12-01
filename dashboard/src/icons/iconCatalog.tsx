import {
    Activity,
    AppWindow,
    Archive,
    Bell,
    BookOpen,
    Bookmark,
    Bot,
    Box,
    Calendar,
    Camera,
    Cloud,
    Code2,
    Compass,
    Cpu,
    Database,
    Disc,
    Download,
    FileText,
    Film,
    Flame,
    Folder,
    Gamepad2,
    GitBranch,
    Globe,
    HardDrive,
    Headphones,
    Heart,
    Home,
    Key,
    Layers,
    LayoutGrid,
    Link2,
    Lock,
    Mail,
    MessageSquare,
    Monitor,
    Music,
    Network,
    Newspaper,
    Palette,
    Play,
    Plug,
    Radio,
    Rocket,
    Router,
    Rss,
    Search,
    Server,
    Settings,
    Shield,
    ShoppingBag,
    Smartphone,
    Sparkles,
    Star,
    Terminal,
    Tv,
    Upload,
    Video,
    Wallet,
    Wifi,
    Workflow,
    Wrench,
    Zap,
    type LucideIcon,
} from "lucide-react";
import type { IconRef } from "../api/client";

export const LUCIDE_ICON_MAP: Record<string, LucideIcon> = {
    activity: Activity,
    "app-window": AppWindow,
    archive: Archive,
    bell: Bell,
    "book-open": BookOpen,
    bookmark: Bookmark,
    bot: Bot,
    box: Box,
    calendar: Calendar,
    camera: Camera,
    cloud: Cloud,
    code: Code2,
    compass: Compass,
    cpu: Cpu,
    database: Database,
    disc: Disc,
    download: Download,
    "file-text": FileText,
    film: Film,
    flame: Flame,
    folder: Folder,
    gamepad: Gamepad2,
    "git-branch": GitBranch,
    globe: Globe,
    "hard-drive": HardDrive,
    headphones: Headphones,
    heart: Heart,
    home: Home,
    key: Key,
    layers: Layers,
    "layout-grid": LayoutGrid,
    link: Link2,
    lock: Lock,
    mail: Mail,
    message: MessageSquare,
    monitor: Monitor,
    music: Music,
    network: Network,
    newspaper: Newspaper,
    palette: Palette,
    play: Play,
    plug: Plug,
    radio: Radio,
    rocket: Rocket,
    router: Router,
    rss: Rss,
    search: Search,
    server: Server,
    settings: Settings,
    shield: Shield,
    shopping: ShoppingBag,
    smartphone: Smartphone,
    sparkles: Sparkles,
    star: Star,
    terminal: Terminal,
    tv: Tv,
    upload: Upload,
    video: Video,
    wallet: Wallet,
    wifi: Wifi,
    workflow: Workflow,
    wrench: Wrench,
    zap: Zap,
};

export interface CatalogIconEntry {
    pack: "dashboard-icons" | "selfhst" | "simple-icons" | "devicon";
    slug: string;
    label: string;
    category: string;
    brandColor: string;
    fallbackLucide: string;
    keywords: string[];
}

/**
 * Curated self-hosted, infrastructure, developer, and daily-driver icon catalog
 * modeled after Dashboard Icons, Selfh.st Icons, Devicon, and Simple Icons.
 * Every entry renders offline-first with crisp tinted vector glyphs and optional
 * server-proxied SVG caching via /api/v1/assets/fetch.
 */
export const CURATED_ICON_CATALOG: CatalogIconEntry[] = [
    {
        pack: "dashboard-icons",
        slug: "proxmox",
        label: "Proxmox VE",
        category: "Infrastructure",
        brandColor: "#e57000",
        fallbackLucide: "server",
        keywords: ["vm", "hypervisor", "pve", "cluster"],
    },
    {
        pack: "dashboard-icons",
        slug: "unifi",
        label: "UniFi Network",
        category: "Networking",
        brandColor: "#0559c9",
        fallbackLucide: "wifi",
        keywords: ["ubiquiti", "router", "udm", "gateway"],
    },
    {
        pack: "dashboard-icons",
        slug: "unifi-protect",
        label: "UniFi Protect",
        category: "Security",
        brandColor: "#0559c9",
        fallbackLucide: "camera",
        keywords: ["nvr", "cameras", "doorbell"],
    },
    {
        pack: "dashboard-icons",
        slug: "home-assistant",
        label: "Home Assistant",
        category: "Smart Home",
        brandColor: "#18bcf2",
        fallbackLucide: "home",
        keywords: ["hass", "iot", "automation"],
    },
    {
        pack: "dashboard-icons",
        slug: "truenas",
        label: "TrueNAS",
        category: "Storage",
        brandColor: "#0095d5",
        fallbackLucide: "hard-drive",
        keywords: ["zfs", "nas", "storage"],
    },
    {
        pack: "dashboard-icons",
        slug: "synology",
        label: "Synology DSM",
        category: "Storage",
        brandColor: "#b5b5b6",
        fallbackLucide: "hard-drive",
        keywords: ["nas", "diskstation"],
    },
    {
        pack: "dashboard-icons",
        slug: "plex",
        label: "Plex",
        category: "Media",
        brandColor: "#e5a00d",
        fallbackLucide: "play",
        keywords: ["movies", "tv", "streaming"],
    },
    {
        pack: "dashboard-icons",
        slug: "jellyfin",
        label: "Jellyfin",
        category: "Media",
        brandColor: "#aa5cc3",
        fallbackLucide: "film",
        keywords: ["media", "movies", "tv"],
    },
    {
        pack: "dashboard-icons",
        slug: "sonarr",
        label: "Sonarr",
        category: "Media",
        brandColor: "#35c5f4",
        fallbackLucide: "tv",
        keywords: ["arr", "shows"],
    },
    {
        pack: "dashboard-icons",
        slug: "radarr",
        label: "Radarr",
        category: "Media",
        brandColor: "#ffc230",
        fallbackLucide: "film",
        keywords: ["arr", "movies"],
    },
    {
        pack: "dashboard-icons",
        slug: "grafana",
        label: "Grafana",
        category: "Observability",
        brandColor: "#f46800",
        fallbackLucide: "activity",
        keywords: ["metrics", "dashboards", "prometheus"],
    },
    {
        pack: "dashboard-icons",
        slug: "prometheus",
        label: "Prometheus",
        category: "Observability",
        brandColor: "#e6522c",
        fallbackLucide: "flame",
        keywords: ["metrics", "monitoring"],
    },
    {
        pack: "dashboard-icons",
        slug: "uptime-kuma",
        label: "Uptime Kuma",
        category: "Observability",
        brandColor: "#5cdd8b",
        fallbackLucide: "activity",
        keywords: ["status", "health", "ping"],
    },
    {
        pack: "dashboard-icons",
        slug: "pihole",
        label: "Pi-hole",
        category: "Networking",
        brandColor: "#96060c",
        fallbackLucide: "shield",
        keywords: ["dns", "adblock"],
    },
    {
        pack: "dashboard-icons",
        slug: "adguard-home",
        label: "AdGuard Home",
        category: "Networking",
        brandColor: "#68bc71",
        fallbackLucide: "shield",
        keywords: ["dns", "adblock"],
    },
    {
        pack: "dashboard-icons",
        slug: "tailscale",
        label: "Tailscale",
        category: "Networking",
        brandColor: "#4b5563",
        fallbackLucide: "network",
        keywords: ["vpn", "wireguard", "mesh"],
    },
    {
        pack: "dashboard-icons",
        slug: "wireguard",
        label: "WireGuard",
        category: "Networking",
        brandColor: "#88171a",
        fallbackLucide: "lock",
        keywords: ["vpn", "tunnel"],
    },
    {
        pack: "dashboard-icons",
        slug: "cloudflare",
        label: "Cloudflare",
        category: "Networking",
        brandColor: "#f38020",
        fallbackLucide: "cloud",
        keywords: ["cdn", "dns", "workers", "tunnel"],
    },
    {
        pack: "dashboard-icons",
        slug: "traefik",
        label: "Traefik",
        category: "Networking",
        brandColor: "#24a1c1",
        fallbackLucide: "router",
        keywords: ["proxy", "ingress"],
    },
    {
        pack: "dashboard-icons",
        slug: "caddy",
        label: "Caddy",
        category: "Networking",
        brandColor: "#22c55e",
        fallbackLucide: "lock",
        keywords: ["proxy", "tls", "reverse-proxy"],
    },
    {
        pack: "dashboard-icons",
        slug: "docker",
        label: "Docker",
        category: "Infrastructure",
        brandColor: "#2496ed",
        fallbackLucide: "box",
        keywords: ["containers", "compose"],
    },
    {
        pack: "dashboard-icons",
        slug: "portainer",
        label: "Portainer",
        category: "Infrastructure",
        brandColor: "#13bef9",
        fallbackLucide: "layers",
        keywords: ["docker", "containers"],
    },
    {
        pack: "dashboard-icons",
        slug: "kubernetes",
        label: "Kubernetes",
        category: "Infrastructure",
        brandColor: "#326ce5",
        fallbackLucide: "cpu",
        keywords: ["k8s", "cluster"],
    },
    {
        pack: "selfhst",
        slug: "immich",
        label: "Immich",
        category: "Media",
        brandColor: "#4250af",
        fallbackLucide: "camera",
        keywords: ["photos", "backup", "gallery"],
    },
    {
        pack: "selfhst",
        slug: "paperless-ngx",
        label: "Paperless-ngx",
        category: "Productivity",
        brandColor: "#17541f",
        fallbackLucide: "file-text",
        keywords: ["documents", "ocr", "pdf"],
    },
    {
        pack: "selfhst",
        slug: "vaultwarden",
        label: "Vaultwarden",
        category: "Security",
        brandColor: "#175ddc",
        fallbackLucide: "key",
        keywords: ["bitwarden", "passwords", "vault"],
    },
    {
        pack: "selfhst",
        slug: "nextcloud",
        label: "Nextcloud",
        category: "Productivity",
        brandColor: "#0082c9",
        fallbackLucide: "cloud",
        keywords: ["files", "drive", "calendar"],
    },
    {
        pack: "selfhst",
        slug: "miniflux",
        label: "Miniflux",
        category: "Reading",
        brandColor: "#33995b",
        fallbackLucide: "rss",
        keywords: ["rss", "feeds", "news"],
    },
    {
        pack: "selfhst",
        slug: "freshrss",
        label: "FreshRSS",
        category: "Reading",
        brandColor: "#0062be",
        fallbackLucide: "rss",
        keywords: ["rss", "feeds"],
    },
    {
        pack: "selfhst",
        slug: "actual-budget",
        label: "Actual Budget",
        category: "Finance",
        brandColor: "#7c3aed",
        fallbackLucide: "wallet",
        keywords: ["budget", "money", "finance"],
    },
    {
        pack: "selfhst",
        slug: "audiobookshelf",
        label: "Audiobookshelf",
        category: "Media",
        brandColor: "#856404",
        fallbackLucide: "headphones",
        keywords: ["podcasts", "audiobooks"],
    },
    {
        pack: "selfhst",
        slug: "navidrome",
        label: "Navidrome",
        category: "Media",
        brandColor: "#0084ff",
        fallbackLucide: "music",
        keywords: ["music", "subsonic"],
    },
    {
        pack: "selfhst",
        slug: "n8n",
        label: "n8n",
        category: "Automation",
        brandColor: "#ea4b71",
        fallbackLucide: "workflow",
        keywords: ["workflows", "automation"],
    },
    {
        pack: "selfhst",
        slug: "ollama",
        label: "Ollama / Open WebUI",
        category: "AI",
        brandColor: "#f5f5f5",
        fallbackLucide: "bot",
        keywords: ["llm", "ai", "chat"],
    },
    {
        pack: "selfhst",
        slug: "gitea",
        label: "Gitea / Forgejo",
        category: "Developer",
        brandColor: "#609926",
        fallbackLucide: "git-branch",
        keywords: ["git", "repos", "code"],
    },
    {
        pack: "simple-icons",
        slug: "github",
        label: "GitHub",
        category: "Developer",
        brandColor: "#e6edf3",
        fallbackLucide: "git-branch",
        keywords: ["git", "code", "pr", "issues"],
    },
    {
        pack: "simple-icons",
        slug: "gitlab",
        label: "GitLab",
        category: "Developer",
        brandColor: "#fc6d26",
        fallbackLucide: "git-branch",
        keywords: ["git", "ci", "repos"],
    },
    {
        pack: "simple-icons",
        slug: "linear",
        label: "Linear",
        category: "Productivity",
        brandColor: "#5e6ad2",
        fallbackLucide: "layers",
        keywords: ["issues", "tasks", "sprint"],
    },
    {
        pack: "simple-icons",
        slug: "notion",
        label: "Notion",
        category: "Productivity",
        brandColor: "#e5e5e5",
        fallbackLucide: "book-open",
        keywords: ["notes", "wiki", "docs"],
    },
    {
        pack: "simple-icons",
        slug: "obsidian",
        label: "Obsidian",
        category: "Productivity",
        brandColor: "#7c3aed",
        fallbackLucide: "sparkles",
        keywords: ["notes", "markdown", "vault"],
    },
    {
        pack: "simple-icons",
        slug: "gmail",
        label: "Gmail / Mail",
        category: "Communication",
        brandColor: "#ea4335",
        fallbackLucide: "mail",
        keywords: ["email", "inbox"],
    },
    {
        pack: "simple-icons",
        slug: "calendar",
        label: "Calendar",
        category: "Productivity",
        brandColor: "#4285f4",
        fallbackLucide: "calendar",
        keywords: ["events", "schedule"],
    },
    {
        pack: "simple-icons",
        slug: "youtube",
        label: "YouTube",
        category: "Media",
        brandColor: "#ff0000",
        fallbackLucide: "video",
        keywords: ["video", "watch"],
    },
    {
        pack: "simple-icons",
        slug: "spotify",
        label: "Spotify",
        category: "Media",
        brandColor: "#1db954",
        fallbackLucide: "music",
        keywords: ["music", "audio"],
    },
    {
        pack: "simple-icons",
        slug: "hackernews",
        label: "Hacker News",
        category: "Reading",
        brandColor: "#ff6600",
        fallbackLucide: "newspaper",
        keywords: ["hn", "tech", "news"],
    },
    {
        pack: "simple-icons",
        slug: "reddit",
        label: "Reddit",
        category: "Reading",
        brandColor: "#ff4500",
        fallbackLucide: "message",
        keywords: ["forum", "social"],
    },
    {
        pack: "devicon",
        slug: "rust",
        label: "Rust / crates.io",
        category: "Developer",
        brandColor: "#dea584",
        fallbackLucide: "code",
        keywords: ["cargo", "docs.rs", "rustlang"],
    },
    {
        pack: "devicon",
        slug: "typescript",
        label: "TypeScript",
        category: "Developer",
        brandColor: "#3178c6",
        fallbackLucide: "code",
        keywords: ["ts", "js", "frontend"],
    },
    {
        pack: "devicon",
        slug: "postgresql",
        label: "PostgreSQL",
        category: "Developer",
        brandColor: "#336791",
        fallbackLucide: "database",
        keywords: ["sql", "db"],
    },
    {
        pack: "devicon",
        slug: "linux",
        label: "Linux / SSH",
        category: "Infrastructure",
        brandColor: "#fcc624",
        fallbackLucide: "terminal",
        keywords: ["shell", "ssh", "arch", "ubuntu"],
    },
];

export function suggestIconFromNameAndUrl(name: string, url: string): IconRef {
    const cleanUrl = url.replace(/^https?:\/\//i, "");
    const haystack = `${name} ${cleanUrl}`.toLowerCase();
    for (const entry of CURATED_ICON_CATALOG) {
        if (
            haystack.includes(entry.slug.replace(/-/g, " ")) ||
            haystack.includes(entry.slug) ||
            entry.keywords.some((k) => haystack.includes(k))
        ) {
            return { kind: "catalog", source: entry.pack, slug: entry.slug };
        }
    }
    const initials = name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() ?? "")
        .join("");
    if (initials.length > 0) {
        return { kind: "monogram", text: initials };
    }
    return { kind: "catalog", source: "lucide", slug: "globe" };
}

export function AppIcon({
    icon,
    size = "md",
    className = "",
    fallbackName = "",
}: {
    icon: IconRef;
    size?: "sm" | "md" | "lg";
    className?: string;
    fallbackName?: string;
}) {
    const boxCls =
        size === "sm"
            ? "h-8 w-8 text-[12px] sm:h-7 sm:w-7 sm:text-[11px]"
            : size === "lg"
              ? "h-12 w-12 text-[16px] sm:h-11 sm:w-11 sm:text-[15px]"
              : "h-11 w-11 text-[14px] sm:h-9 sm:w-9 sm:text-[13px]";
    const glyphCls =
        size === "sm"
            ? "h-4 w-4 sm:h-3.5 sm:w-3.5"
            : size === "lg"
              ? "h-6 w-6 sm:h-5 sm:w-5"
              : "h-5 w-5 sm:h-4 sm:w-4";

    if (icon.kind === "asset") {
        return (
            <span
                className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] ${boxCls} ${className}`}
            >
                <img
                    src={`/api/v1/assets/${encodeURIComponent(icon.hash)}`}
                    alt=""
                    loading="lazy"
                    className="h-[72%] w-[72%] object-contain"
                />
            </span>
        );
    }

    if (icon.kind === "favicon") {
        if (icon.cached_hash) {
            return (
                <span
                    className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] ${boxCls} ${className}`}
                >
                    <img
                        src={`/api/v1/assets/${encodeURIComponent(icon.cached_hash)}`}
                        alt=""
                        loading="lazy"
                        className="h-[72%] w-[72%] object-contain"
                    />
                </span>
            );
        }
        const fallback = suggestIconFromNameAndUrl(fallbackName, icon.site_url);
        if (fallback.kind !== "favicon") {
            return <AppIcon icon={fallback} size={size} className={className} />;
        }
    }

    if (icon.kind === "emoji") {
        return (
            <span
                className={`inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] leading-none ${boxCls} ${className}`}
                aria-hidden="true"
            >
                {icon.value}
            </span>
        );
    }

    if (icon.kind === "monogram") {
        return (
            <span
                className={`inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] font-mono font-semibold uppercase ${boxCls} ${className}`}
                style={{
                    backgroundColor: icon.color ? `${icon.color}26` : "var(--accent-soft)",
                    color: icon.color ?? "var(--accent)",
                }}
                aria-hidden="true"
            >
                {icon.text.slice(0, 2)}
            </span>
        );
    }

    if (icon.kind === "catalog") {
        if (icon.source === "lucide") {
            const LucideComp = LUCIDE_ICON_MAP[icon.slug] ?? Globe;
            return (
                <span
                    className={`inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)] ${boxCls} ${className}`}
                    aria-hidden="true"
                >
                    <LucideComp className={glyphCls} />
                </span>
            );
        }
        const entry = CURATED_ICON_CATALOG.find(
            (e) => e.slug === icon.slug && (!icon.source || e.pack === icon.source),
        );
        const IconComp = LUCIDE_ICON_MAP[entry?.fallbackLucide ?? "globe"] ?? Globe;
        const color = entry?.brandColor ?? "var(--accent)";
        return (
            <span
                className={`inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] ${boxCls} ${className}`}
                style={{
                    backgroundColor: entry ? `${entry.brandColor}22` : "var(--accent-soft)",
                    color,
                }}
                aria-hidden="true"
            >
                <IconComp className={glyphCls} />
            </span>
        );
    }

    return (
        <span
            className={`inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)] ${boxCls} ${className}`}
            aria-hidden="true"
        >
            <Globe className={glyphCls} />
        </span>
    );
}
