import { useMemo, useState, type CSSProperties } from "react";
import {
    ArrowDown,
    ArrowUp,
    Coffee,
    Compass,
    Copy,
    ExternalLink,
    Eye,
    EyeOff,
    Globe,
    Home,
    Info,
    KeyRound,
    Layers,
    Lightbulb,
    Monitor,
    Music,
    Palette,
    Plus,
    Power,
    Search,
    Shield,
    Smartphone,
    Sparkles,
    Thermometer,
    Trash2,
    Tv,
    Utensils,
    Wifi,
} from "lucide-react";
import type {
    GuestAllowedDevice,
    GuestLink,
    GuestNote,
    GuestPortalConfig,
    GuestSectionId,
    Resource,
} from "../api/client";
import { BUILTIN_THEMES, DEFAULT_THEME } from "../theme/themes";
import { SentinelLogo } from "./SentinelLogo";
import { Badge, Button, IosSwitch } from "./ui";

const DEFAULT_SECTION_ORDER: GuestSectionId[] = ["devices", "links", "notes", "wifi"];

const SECTION_META: Record<GuestSectionId, { label: string; description: string }> = {
    devices: {
        label: "Room Controls",
        description: "Allowlisted lights, switches & clamped thermostats",
    },
    links: {
        label: "Services & Quick Links",
        description: "Media servers, local apps, or neighborhood links",
    },
    notes: {
        label: "House Guide",
        description: "Helpful hospitality cards (TV, coffee, entry, checkout)",
    },
    wifi: {
        label: "Guest Wi-Fi Card",
        description: "Scannable Wi-Fi QR code & copyable password",
    },
};

export const NOTE_ICONS = [
    { id: "info", label: "Info", Icon: Info },
    { id: "tv", label: "TV", Icon: Tv },
    { id: "coffee", label: "Coffee", Icon: Coffee },
    { id: "food", label: "Food", Icon: Utensils },
    { id: "local", label: "Local", Icon: Compass },
    { id: "wifi", label: "Wi-Fi", Icon: Wifi },
    { id: "home", label: "Home", Icon: Home },
    { id: "key", label: "Entry", Icon: KeyRound },
    { id: "shield", label: "Safety", Icon: Shield },
    { id: "music", label: "Audio", Icon: Music },
    { id: "sparkles", label: "Tips", Icon: Sparkles },
] as const;

const NOTE_TEMPLATES: Array<{ title: string; body: string; icon: string; span: "half" | "full" }> = [
    {
        title: "TV & Streaming",
        body: "Use the living room remote — all streaming apps are signed into the Guest profile.",
        icon: "tv",
        span: "half",
    },
    {
        title: "Coffee & Kitchen",
        body: "Help yourself to anything in the fridge, pantry, or coffee bar.",
        icon: "coffee",
        span: "half",
    },
    {
        title: "Local Favorites",
        body: "Our favorite coffee shops, restaurants, and parks are all within 10 minutes.",
        icon: "food",
        span: "half",
    },
    {
        title: "Parking & Entry",
        body: "Park anywhere in the driveway. Tap the front keypad to lock when heading out.",
        icon: "key",
        span: "half",
    },
    {
        title: "House Rules & Checkout",
        body: "No need to strip the beds — just leave used towels in the bathroom and enjoy your trip!",
        icon: "home",
        span: "full",
    },
    {
        title: "Blank Note Card",
        body: "Add helpful instructions or notes for your guests.",
        icon: "info",
        span: "half",
    },
];

export function resolveGuestNoteIcon(name: string) {
    return NOTE_ICONS.find((entry) => entry.id === name)?.Icon ?? Info;
}

type BuilderSelection =
    | { kind: "hero" }
    | { kind: "note"; id: string }
    | { kind: "link"; id: string }
    | { kind: "device"; resourceId: string }
    | { kind: "wifi" }
    | { kind: "footer" };

type InspectorTab = "selected" | "layout" | "add";

function normalizeSectionOrder(raw?: GuestSectionId[]): GuestSectionId[] {
    const out: GuestSectionId[] = [];
    for (const s of raw ?? []) {
        if (DEFAULT_SECTION_ORDER.includes(s) && !out.includes(s)) {
            out.push(s);
        }
    }
    for (const s of DEFAULT_SECTION_ORDER) {
        if (!out.includes(s)) out.push(s);
    }
    return out;
}

function moveItem<T>(arr: T[], idx: number, dir: -1 | 1): T[] {
    const target = idx + dir;
    if (target < 0 || target >= arr.length) return arr;
    const copy = [...arr];
    const [moved] = copy.splice(idx, 1);
    if (moved !== undefined) {
        copy.splice(target, 0, moved);
    }
    return copy;
}

interface GuestPortalBuilderProps {
    cfg: GuestPortalConfig;
    setCfg: React.Dispatch<React.SetStateAction<GuestPortalConfig>>;
    resources: Resource[];
    eligibleDevices: Resource[];
    shareUrl: string;
}

export function GuestPortalBuilder({
    cfg,
    setCfg,
    resources,
    eligibleDevices,
    shareUrl,
}: GuestPortalBuilderProps) {
    const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
    const [inspectorTab, setInspectorTab] = useState<InspectorTab>("selected");
    const [selection, setSelection] = useState<BuilderSelection>({ kind: "hero" });
    const [devicePick, setDevicePick] = useState("");

    const resourceById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);
    const sectionOrder = useMemo(() => normalizeSectionOrder(cfg.section_order), [cfg.section_order]);
    const hiddenSet = useMemo(
        () => new Set<GuestSectionId>(cfg.hidden_sections ?? []),
        [cfg.hidden_sections],
    );

    const activeTheme = useMemo(
        () => BUILTIN_THEMES.find((t) => t.id === cfg.theme_id) ?? DEFAULT_THEME,
        [cfg.theme_id],
    );

    // Scoped CSS tokens so the live preview renders in the EXACT selected Guest Portal theme
    // without changing the admin dashboard's own palette.
    const previewStyle = useMemo(() => {
        const p = activeTheme.palette;
        return {
            "--bg-canvas": p.bgCanvas,
            "--bg-surface": p.bgSurface,
            "--bg-subtle": p.bgSubtle,
            "--bg-elevated": p.bgElevated,
            "--bg-hover": p.bgHover,
            "--border-subtle": p.borderSubtle,
            "--border-strong": p.borderStrong,
            "--text-primary": p.textPrimary,
            "--text-secondary": p.textSecondary,
            "--text-muted": p.textMuted,
            "--accent": p.accent,
            "--accent-hover": p.accentHover,
            "--accent-fg": p.accentFg,
            "--accent-soft": `color-mix(in srgb, ${p.accent} 16%, transparent)`,
            "--status-ok": p.ok,
            "--status-warn": p.warn,
            "--status-err": p.err,
            backgroundColor: p.bgCanvas,
            color: p.textPrimary,
            backgroundImage: `radial-gradient(color-mix(in srgb, ${p.borderStrong} 65%, transparent) 1px, transparent 1px)`,
            backgroundSize: "18px 18px",
        } as CSSProperties;
    }, [activeTheme]);

    const selectBlock = (next: BuilderSelection) => {
        setSelection(next);
        setInspectorTab("selected");
    };

    const toggleSectionVisible = (sec: GuestSectionId) => {
        setCfg((prev) => {
            const current = new Set<GuestSectionId>(prev.hidden_sections ?? []);
            if (current.has(sec)) {
                current.delete(sec);
            } else {
                current.add(sec);
            }
            return { ...prev, hidden_sections: Array.from(current) };
        });
    };

    const moveSection = (idx: number, dir: -1 | 1) => {
        setCfg((prev) => ({
            ...prev,
            section_order: moveItem(normalizeSectionOrder(prev.section_order), idx, dir),
        }));
    };

    const addNoteFromTemplate = (tpl: {
        title: string;
        body: string;
        icon: string;
        span: "half" | "full";
    }) => {
        const id = `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        const note: GuestNote = {
            id,
            title: tpl.title,
            body: tpl.body,
            icon: tpl.icon,
            span: tpl.span,
        };
        setCfg((prev) => ({
            ...prev,
            hidden_sections: (prev.hidden_sections ?? []).filter((s) => s !== "notes"),
            house_notes: [...prev.house_notes, note],
        }));
        selectBlock({ kind: "note", id });
    };

    const addBlankLink = () => {
        const id = `link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        const link: GuestLink = {
            id,
            name: "Local Service",
            url: "https://example.com",
            description: "Quick access for guests",
            category: "Quick Link",
        };
        setCfg((prev) => ({
            ...prev,
            hidden_sections: (prev.hidden_sections ?? []).filter((s) => s !== "links"),
            links: [...prev.links, link],
        }));
        selectBlock({ kind: "link", id });
    };

    const addDeviceControl = (resourceId: string) => {
        const res = resourceById.get(resourceId);
        if (!res) return;
        const isClimate =
            res.kind.toLowerCase().includes("thermostat") || res.kind.toLowerCase().includes("climate");
        const entry: GuestAllowedDevice = {
            resource_id: res.id,
            label: res.name,
            allow_power: !isClimate,
            allow_brightness: res.kind.toLowerCase().includes("light"),
            allow_climate: isClimate,
            min_temp_f: 65,
            max_temp_f: 75,
        };
        setCfg((prev) => ({
            ...prev,
            hidden_sections: (prev.hidden_sections ?? []).filter((s) => s !== "devices"),
            allowed_devices: [...prev.allowed_devices, entry],
        }));
        setDevicePick("");
        selectBlock({ kind: "device", resourceId: res.id });
    };

    const selectedNoteIdx =
        selection.kind === "note" ? cfg.house_notes.findIndex((n) => n.id === selection.id) : -1;
    const selectedNote = selectedNoteIdx >= 0 ? cfg.house_notes[selectedNoteIdx] : null;

    const selectedLinkIdx =
        selection.kind === "link" ? cfg.links.findIndex((l) => l.id === selection.id) : -1;
    const selectedLink = selectedLinkIdx >= 0 ? cfg.links[selectedLinkIdx] : null;

    const selectedDeviceIdx =
        selection.kind === "device"
            ? cfg.allowed_devices.findIndex((d) => d.resource_id === selection.resourceId)
            : -1;
    const selectedDevice = selectedDeviceIdx >= 0 ? cfg.allowed_devices[selectedDeviceIdx] : null;

    const isSelected = (candidate: BuilderSelection) => {
        if (selection.kind !== candidate.kind) return false;
        if (selection.kind === "note" && candidate.kind === "note") return selection.id === candidate.id;
        if (selection.kind === "link" && candidate.kind === "link") return selection.id === candidate.id;
        if (selection.kind === "device" && candidate.kind === "device") {
            return selection.resourceId === candidate.resourceId;
        }
        return true;
    };

    const ringClass = (active: boolean) =>
        active
            ? "ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-canvas)]"
            : "hover:ring-1 hover:ring-[var(--accent)]/60";

    const displayHost = useMemo(() => {
        try {
            return new URL(shareUrl).host;
        } catch {
            return "guest.local/guest";
        }
    }, [shareUrl]);

    const showClock = cfg.show_clock ?? true;
    const heroBadge = cfg.hero_badge?.trim() || "Guest Access";
    const footerText =
        cfg.footer_text !== undefined
            ? cfg.footer_text
            : "Hosted privately on this home network · Powered by Sentinel";

    return (
        <div className="space-y-4">
            {/* Studio Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                        <Palette className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Interactive Portal Builder
                    </span>
                    <span className="hidden text-xs text-[var(--text-muted)] sm:inline">
                        · Click any card in the preview to edit it live
                    </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        aria-label="Guest Portal Theme"
                        value={cfg.theme_id}
                        onChange={(e) => setCfg((p) => ({ ...p, theme_id: e.target.value }))}
                        className="h-8 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)]"
                    >
                        {BUILTIN_THEMES.map((t) => (
                            <option key={t.id} value={t.id}>
                                {t.name} ({t.mode})
                            </option>
                        ))}
                    </select>

                    <div className="inline-flex items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                        <button
                            type="button"
                            onClick={() => setViewport("desktop")}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                                viewport === "desktop"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Monitor className="h-3 w-3" />
                            Desktop
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewport("mobile")}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                                viewport === "mobile"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Smartphone className="h-3 w-3" />
                            Phone
                        </button>
                    </div>
                </div>
            </div>

            {/* Side-by-Side Live Preview (7 cols) + Context Inspector (5 cols) */}
            <div className="grid items-start gap-5 xl:grid-cols-12">
                {/* LIVE INTERACTIVE PREVIEW */}
                <div className="xl:col-span-7">
                    <div
                        className={`mx-auto overflow-hidden rounded-3xl border border-[var(--border-strong)]/70 shadow-lg transition-all duration-200 ${
                            viewport === "mobile" ? "max-w-[390px]" : "w-full"
                        }`}
                    >
                        {/* Browser / Phone Top Bar */}
                        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
                            <div className="flex items-center gap-1.5">
                                <span className="h-2.5 w-2.5 rounded-full bg-[var(--status-err)]/70" />
                                <span className="h-2.5 w-2.5 rounded-full bg-[var(--status-warn)]/70" />
                                <span className="h-2.5 w-2.5 rounded-full bg-[var(--status-ok)]/70" />
                            </div>
                            <div className="truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-0.5 font-mono text-[10.5px]">
                                {displayHost}
                            </div>
                            <Badge tone={cfg.enabled ? "ok" : "warn"}>{cfg.enabled ? "Live" : "Off"}</Badge>
                        </div>

                        {/* Themed Guest Portal Preview Canvas */}
                        <div
                            style={previewStyle}
                            className="max-h-[680px] overflow-y-auto px-4 py-6 sm:px-6 sm:py-7"
                        >
                            <div className="mx-auto max-w-3xl space-y-5">
                                {/* HERO CARD */}
                                <div
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => selectBlock({ kind: "hero" })}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            selectBlock({ kind: "hero" });
                                        }
                                    }}
                                    className={`cursor-pointer rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4 transition sm:p-5 ${ringClass(
                                        isSelected({ kind: "hero" }),
                                    )}`}
                                >
                                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <SentinelLogo size={34} />
                                            <div className="min-w-0">
                                                <div className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                                    <Sparkles className="h-2.5 w-2.5" />
                                                    {heroBadge}
                                                </div>
                                                <div className="truncate text-lg font-semibold tracking-tight text-[var(--text-primary)] sm:text-xl">
                                                    {cfg.title || "Welcome Home"}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            {showClock && (
                                                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-primary)]">
                                                    9:41 PM
                                                </span>
                                            )}
                                            {cfg.show_weather && (
                                                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                                                    72°F · Clear
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {cfg.subtitle && (
                                        <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                                            {cfg.subtitle}
                                        </p>
                                    )}

                                    {cfg.search_enabled && cfg.search_engines.length > 0 && (
                                        <div className="mt-3 space-y-2">
                                            <div className="flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-1">
                                                <Search className="ml-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                                                <span className="flex-1 text-xs text-[var(--text-muted)]">
                                                    Search{" "}
                                                    {cfg.search_engines.find(
                                                        (e) => e.prefix === cfg.search_default_engine,
                                                    )?.name ?? cfg.search_engines[0]?.name}
                                                    …
                                                </span>
                                                <span className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[10.5px] font-semibold text-[var(--accent-fg)]">
                                                    Go
                                                </span>
                                            </div>
                                            {cfg.search_engines.length > 1 && (
                                                <div className="flex flex-wrap gap-1">
                                                    {cfg.search_engines.map((eng) => {
                                                        const active =
                                                            eng.prefix === cfg.search_default_engine;
                                                        return (
                                                            <span
                                                                key={eng.prefix}
                                                                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                                                    active
                                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)]"
                                                                }`}
                                                            >
                                                                {eng.name}
                                                            </span>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {/* ORDERED SECTIONS */}
                                {sectionOrder.map((sec) => {
                                    const hidden = hiddenSet.has(sec);
                                    if (hidden) return null;

                                    if (sec === "devices") {
                                        if (cfg.allowed_devices.length === 0) return null;
                                        return (
                                            <section key="devices" className="space-y-2">
                                                <div className="flex items-center justify-between">
                                                    <h3 className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                        Room Controls
                                                    </h3>
                                                    <button
                                                        type="button"
                                                        onClick={() => setInspectorTab("add")}
                                                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                                    >
                                                        <Plus className="h-2.5 w-2.5" /> Add
                                                    </button>
                                                </div>
                                                <div
                                                    className={`grid gap-2.5 ${
                                                        viewport === "mobile"
                                                            ? "grid-cols-1"
                                                            : "grid-cols-1 sm:grid-cols-2"
                                                    }`}
                                                >
                                                    {cfg.allowed_devices.map((dev) => {
                                                        const real = resourceById.get(dev.resource_id);
                                                        const label = dev.label || real?.name || "Device";
                                                        return (
                                                            <div
                                                                key={dev.resource_id}
                                                                role="button"
                                                                tabIndex={0}
                                                                onClick={() =>
                                                                    selectBlock({
                                                                        kind: "device",
                                                                        resourceId: dev.resource_id,
                                                                    })
                                                                }
                                                                onKeyDown={(e) => {
                                                                    if (e.key === "Enter" || e.key === " ") {
                                                                        e.preventDefault();
                                                                        selectBlock({
                                                                            kind: "device",
                                                                            resourceId: dev.resource_id,
                                                                        });
                                                                    }
                                                                }}
                                                                className={`cursor-pointer rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-3.5 transition ${ringClass(
                                                                    isSelected({
                                                                        kind: "device",
                                                                        resourceId: dev.resource_id,
                                                                    }),
                                                                )}`}
                                                            >
                                                                <div className="flex items-center justify-between gap-2">
                                                                    <div className="flex min-w-0 items-center gap-2">
                                                                        {dev.allow_climate ? (
                                                                            <Thermometer className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                                                        ) : (
                                                                            <Lightbulb className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                                                        )}
                                                                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                            {label}
                                                                        </span>
                                                                    </div>
                                                                    {dev.allow_climate ? (
                                                                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                                            {dev.min_temp_f ?? 65}–
                                                                            {dev.max_temp_f ?? 75}°F
                                                                        </span>
                                                                    ) : (
                                                                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                                                                            <Power className="h-3 w-3" />
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                {dev.allow_brightness &&
                                                                    !dev.allow_climate && (
                                                                        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                                                            <div className="h-full w-2/3 rounded-full bg-[var(--accent)]" />
                                                                        </div>
                                                                    )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </section>
                                        );
                                    }

                                    if (sec === "links") {
                                        if (cfg.links.length === 0) return null;
                                        return (
                                            <section key="links" className="space-y-2">
                                                <div className="flex items-center justify-between">
                                                    <h3 className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                        Services &amp; Quick Links
                                                    </h3>
                                                    <button
                                                        type="button"
                                                        onClick={addBlankLink}
                                                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                                    >
                                                        <Plus className="h-2.5 w-2.5" /> Add Link
                                                    </button>
                                                </div>
                                                <div
                                                    className={`grid gap-2.5 ${
                                                        viewport === "mobile"
                                                            ? "grid-cols-1"
                                                            : "grid-cols-1 sm:grid-cols-2"
                                                    }`}
                                                >
                                                    {cfg.links.map((link) => (
                                                        <div
                                                            key={link.id}
                                                            role="button"
                                                            tabIndex={0}
                                                            onClick={() =>
                                                                selectBlock({ kind: "link", id: link.id })
                                                            }
                                                            onKeyDown={(e) => {
                                                                if (e.key === "Enter" || e.key === " ") {
                                                                    e.preventDefault();
                                                                    selectBlock({
                                                                        kind: "link",
                                                                        id: link.id,
                                                                    });
                                                                }
                                                            }}
                                                            className={`cursor-pointer rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-3.5 transition ${ringClass(
                                                                isSelected({ kind: "link", id: link.id }),
                                                            )}`}
                                                        >
                                                            <div className="flex items-center justify-between gap-2">
                                                                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                    {link.name || "Untitled Link"}
                                                                </span>
                                                                <ExternalLink className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                                                            </div>
                                                            {link.description && (
                                                                <p className="mt-1 line-clamp-2 text-[11px] text-[var(--text-secondary)]">
                                                                    {link.description}
                                                                </p>
                                                            )}
                                                            {link.category && (
                                                                <span className="mt-2 inline-block rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--text-muted)]">
                                                                    {link.category}
                                                                </span>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            </section>
                                        );
                                    }

                                    if (sec === "notes") {
                                        return (
                                            <section key="notes" className="space-y-2">
                                                <div className="flex items-center justify-between">
                                                    <h3 className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                        House Guide
                                                    </h3>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            addNoteFromTemplate({
                                                                title: "New Guide Card",
                                                                body: "Add helpful details for your guests.",
                                                                icon: "info",
                                                                span: "half",
                                                            })
                                                        }
                                                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                                    >
                                                        <Plus className="h-2.5 w-2.5" /> Add Card
                                                    </button>
                                                </div>
                                                {cfg.house_notes.length === 0 ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => setInspectorTab("add")}
                                                        className="w-full cursor-pointer rounded-2xl border border-dashed border-[var(--border-strong)] p-4 text-center text-xs text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                                    >
                                                        + Click to add your first House Guide card
                                                    </button>
                                                ) : (
                                                    <div
                                                        className={`grid gap-2.5 ${
                                                            viewport === "mobile"
                                                                ? "grid-cols-1"
                                                                : "grid-cols-1 sm:grid-cols-2"
                                                        }`}
                                                    >
                                                        {cfg.house_notes.map((note) => {
                                                            const Icon = resolveGuestNoteIcon(note.icon);
                                                            const fullWidth =
                                                                note.span === "full" &&
                                                                viewport === "desktop";
                                                            return (
                                                                <div
                                                                    key={note.id}
                                                                    role="button"
                                                                    tabIndex={0}
                                                                    onClick={() =>
                                                                        selectBlock({
                                                                            kind: "note",
                                                                            id: note.id,
                                                                        })
                                                                    }
                                                                    onKeyDown={(e) => {
                                                                        if (
                                                                            e.key === "Enter" ||
                                                                            e.key === " "
                                                                        ) {
                                                                            e.preventDefault();
                                                                            selectBlock({
                                                                                kind: "note",
                                                                                id: note.id,
                                                                            });
                                                                        }
                                                                    }}
                                                                    className={`cursor-pointer rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-3.5 transition ${
                                                                        fullWidth ? "sm:col-span-2" : ""
                                                                    } ${ringClass(
                                                                        isSelected({
                                                                            kind: "note",
                                                                            id: note.id,
                                                                        }),
                                                                    )}`}
                                                                >
                                                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                                                        <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                                        <span className="truncate">
                                                                            {note.title || "Untitled Note"}
                                                                        </span>
                                                                    </div>
                                                                    <p className="mt-1.5 whitespace-pre-line text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                                                        {note.body ||
                                                                            "Click to edit card text…"}
                                                                    </p>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </section>
                                        );
                                    }

                                    if (sec === "wifi") {
                                        if (!cfg.wifi_ssid.trim()) return null;
                                        return (
                                            <div
                                                key="wifi"
                                                role="button"
                                                tabIndex={0}
                                                onClick={() => selectBlock({ kind: "wifi" })}
                                                onKeyDown={(e) => {
                                                    if (e.key === "Enter" || e.key === " ") {
                                                        e.preventDefault();
                                                        selectBlock({ kind: "wifi" });
                                                    }
                                                }}
                                                className={`flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4 transition ${ringClass(
                                                    isSelected({ kind: "wifi" }),
                                                )}`}
                                            >
                                                <div className="space-y-1">
                                                    <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                                        <Wifi className="h-3 w-3" /> Guest Wi-Fi
                                                    </div>
                                                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                                                        {cfg.wifi_ssid}
                                                    </div>
                                                    {cfg.wifi_password && (
                                                        <span className="inline-block rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[10.5px]">
                                                            {cfg.wifi_password}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-white/95 text-[10px] font-bold text-neutral-800">
                                                    QR
                                                </div>
                                            </div>
                                        );
                                    }

                                    return null;
                                })}

                                {/* FOOTER */}
                                <div
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => selectBlock({ kind: "footer" })}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            selectBlock({ kind: "footer" });
                                        }
                                    }}
                                    className={`cursor-pointer rounded-xl px-3 py-2 text-center text-[10.5px] text-[var(--text-muted)] transition ${ringClass(
                                        isSelected({ kind: "footer" }),
                                    )}`}
                                >
                                    {footerText || "Click to add a footer message (currently hidden)"}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* CONTEXT-AWARE INSPECTOR & LAYOUT ORGANIZER */}
                <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 xl:col-span-5">
                    {/* Inspector Tabs */}
                    <div className="mb-4 grid grid-cols-3 gap-1 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 p-1">
                        {(
                            [
                                { id: "selected", label: "Edit Card" },
                                { id: "layout", label: "Sections" },
                                { id: "add", label: "+ Add Block" },
                            ] as const
                        ).map((tab) => (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setInspectorTab(tab.id)}
                                className={`cursor-pointer rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
                                    inspectorTab === tab.id
                                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>

                    {/* TAB 1: EDIT SELECTED CARD */}
                    {inspectorTab === "selected" && (
                        <div className="space-y-4">
                            {selection.kind === "hero" && (
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                                            Welcome Hero Card
                                        </span>
                                        <Badge tone="neutral">Always on top</Badge>
                                    </div>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Eyebrow Badge
                                        </span>
                                        <input
                                            value={cfg.hero_badge ?? "Guest Access"}
                                            onChange={(e) =>
                                                setCfg((p) => ({ ...p, hero_badge: e.target.value }))
                                            }
                                            placeholder="Guest Access"
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Portal Title
                                        </span>
                                        <input
                                            value={cfg.title}
                                            onChange={(e) => setCfg((p) => ({ ...p, title: e.target.value }))}
                                            placeholder="Welcome Home"
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Welcome Subtitle
                                        </span>
                                        <textarea
                                            rows={2}
                                            value={cfg.subtitle}
                                            onChange={(e) =>
                                                setCfg((p) => ({ ...p, subtitle: e.target.value }))
                                            }
                                            placeholder="Everything you need for a comfortable stay."
                                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs"
                                        />
                                    </label>
                                    <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
                                        <div className="flex items-center justify-between text-xs">
                                            <span className="font-medium text-[var(--text-primary)]">
                                                Show Live Clock
                                            </span>
                                            <IosSwitch
                                                checked={showClock}
                                                onChange={(show_clock) =>
                                                    setCfg((p) => ({ ...p, show_clock }))
                                                }
                                                ariaLabel="Show Live Clock"
                                            />
                                        </div>
                                        <div className="flex items-center justify-between text-xs">
                                            <span className="font-medium text-[var(--text-primary)]">
                                                Show Local Weather
                                            </span>
                                            <IosSwitch
                                                checked={cfg.show_weather}
                                                onChange={(show_weather) =>
                                                    setCfg((p) => ({ ...p, show_weather }))
                                                }
                                                ariaLabel="Show Local Weather"
                                            />
                                        </div>
                                        <div className="flex items-center justify-between text-xs">
                                            <span className="font-medium text-[var(--text-primary)]">
                                                Show Search Bar
                                            </span>
                                            <IosSwitch
                                                checked={cfg.search_enabled}
                                                onChange={(search_enabled) =>
                                                    setCfg((p) => ({ ...p, search_enabled }))
                                                }
                                                ariaLabel="Show Search Bar"
                                            />
                                        </div>
                                    </div>
                                </div>
                            )}

                            {selection.kind === "note" && selectedNote && (
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                                            House Guide Card
                                        </span>
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                title="Move earlier"
                                                disabled={selectedNoteIdx === 0}
                                                onClick={() =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        house_notes: moveItem(
                                                            p.house_notes,
                                                            selectedNoteIdx,
                                                            -1,
                                                        ),
                                                    }))
                                                }
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                            >
                                                <ArrowUp className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                title="Move later"
                                                disabled={selectedNoteIdx >= cfg.house_notes.length - 1}
                                                onClick={() =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        house_notes: moveItem(
                                                            p.house_notes,
                                                            selectedNoteIdx,
                                                            1,
                                                        ),
                                                    }))
                                                }
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                            >
                                                <ArrowDown className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                title="Duplicate card"
                                                onClick={() =>
                                                    addNoteFromTemplate({
                                                        title: `${selectedNote.title} (Copy)`,
                                                        body: selectedNote.body,
                                                        icon: selectedNote.icon,
                                                        span: selectedNote.span ?? "half",
                                                    })
                                                }
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            >
                                                <Copy className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                title="Delete card"
                                                onClick={() => {
                                                    setCfg((p) => ({
                                                        ...p,
                                                        house_notes: p.house_notes.filter(
                                                            (n) => n.id !== selectedNote.id,
                                                        ),
                                                    }));
                                                    setSelection({ kind: "hero" });
                                                }}
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                    </div>

                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Title
                                        </span>
                                        <input
                                            value={selectedNote.title}
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    house_notes: p.house_notes.map((n) =>
                                                        n.id === selectedNote.id
                                                            ? { ...n, title: e.target.value }
                                                            : n,
                                                    ),
                                                }))
                                            }
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>

                                    <div className="space-y-1.5 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">Icon</span>
                                        <div className="grid grid-cols-6 gap-1.5">
                                            {NOTE_ICONS.map(({ id, label, Icon }) => {
                                                const active = selectedNote.icon === id;
                                                return (
                                                    <button
                                                        key={id}
                                                        type="button"
                                                        title={label}
                                                        onClick={() =>
                                                            setCfg((p) => ({
                                                                ...p,
                                                                house_notes: p.house_notes.map((n) =>
                                                                    n.id === selectedNote.id
                                                                        ? { ...n, icon: id }
                                                                        : n,
                                                                ),
                                                            }))
                                                        }
                                                        className={`flex cursor-pointer flex-col items-center gap-0.5 rounded-xl border py-1.5 text-[10px] transition ${
                                                            active
                                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                        }`}
                                                    >
                                                        <Icon className="h-3.5 w-3.5" />
                                                        <span className="truncate">{label}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Card Content
                                        </span>
                                        <textarea
                                            rows={4}
                                            value={selectedNote.body}
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    house_notes: p.house_notes.map((n) =>
                                                        n.id === selectedNote.id
                                                            ? { ...n, body: e.target.value }
                                                            : n,
                                                    ),
                                                }))
                                            }
                                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs leading-relaxed"
                                        />
                                    </label>

                                    <div className="space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Card Width (Desktop)
                                        </span>
                                        <div className="grid grid-cols-2 gap-1.5">
                                            {(["half", "full"] as const).map((spanVal) => {
                                                const active = (selectedNote.span ?? "half") === spanVal;
                                                return (
                                                    <button
                                                        key={spanVal}
                                                        type="button"
                                                        onClick={() =>
                                                            setCfg((p) => ({
                                                                ...p,
                                                                house_notes: p.house_notes.map((n) =>
                                                                    n.id === selectedNote.id
                                                                        ? { ...n, span: spanVal }
                                                                        : n,
                                                                ),
                                                            }))
                                                        }
                                                        className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                                                            active
                                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                                        }`}
                                                    >
                                                        {spanVal === "half"
                                                            ? "Half Width (1/2)"
                                                            : "Full Width"}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {selection.kind === "link" && selectedLink && (
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                                            Quick Link Card
                                        </span>
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                disabled={selectedLinkIdx === 0}
                                                onClick={() =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        links: moveItem(p.links, selectedLinkIdx, -1),
                                                    }))
                                                }
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] disabled:opacity-35"
                                            >
                                                <ArrowUp className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                disabled={selectedLinkIdx >= cfg.links.length - 1}
                                                onClick={() =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        links: moveItem(p.links, selectedLinkIdx, 1),
                                                    }))
                                                }
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] disabled:opacity-35"
                                            >
                                                <ArrowDown className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCfg((p) => ({
                                                        ...p,
                                                        links: p.links.filter(
                                                            (l) => l.id !== selectedLink.id,
                                                        ),
                                                    }));
                                                    setSelection({ kind: "hero" });
                                                }}
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">Name</span>
                                        <input
                                            value={selectedLink.name}
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    links: p.links.map((l) =>
                                                        l.id === selectedLink.id
                                                            ? { ...l, name: e.target.value }
                                                            : l,
                                                    ),
                                                }))
                                            }
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">URL</span>
                                        <input
                                            value={selectedLink.url}
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    links: p.links.map((l) =>
                                                        l.id === selectedLink.id
                                                            ? { ...l, url: e.target.value }
                                                            : l,
                                                    ),
                                                }))
                                            }
                                            placeholder="https://…"
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs"
                                        />
                                    </label>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Category Pill
                                        </span>
                                        <input
                                            value={selectedLink.category}
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    links: p.links.map((l) =>
                                                        l.id === selectedLink.id
                                                            ? { ...l, category: e.target.value }
                                                            : l,
                                                    ),
                                                }))
                                            }
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Description
                                        </span>
                                        <textarea
                                            rows={2}
                                            value={selectedLink.description}
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    links: p.links.map((l) =>
                                                        l.id === selectedLink.id
                                                            ? { ...l, description: e.target.value }
                                                            : l,
                                                    ),
                                                }))
                                            }
                                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs"
                                        />
                                    </label>
                                </div>
                            )}

                            {selection.kind === "device" && selectedDevice && (
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                                            Room Control Card
                                        </span>
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                disabled={selectedDeviceIdx === 0}
                                                onClick={() =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        allowed_devices: moveItem(
                                                            p.allowed_devices,
                                                            selectedDeviceIdx,
                                                            -1,
                                                        ),
                                                    }))
                                                }
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] disabled:opacity-35"
                                            >
                                                <ArrowUp className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                disabled={selectedDeviceIdx >= cfg.allowed_devices.length - 1}
                                                onClick={() =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        allowed_devices: moveItem(
                                                            p.allowed_devices,
                                                            selectedDeviceIdx,
                                                            1,
                                                        ),
                                                    }))
                                                }
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] disabled:opacity-35"
                                            >
                                                <ArrowDown className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCfg((p) => ({
                                                        ...p,
                                                        allowed_devices: p.allowed_devices.filter(
                                                            (d) =>
                                                                d.resource_id !== selectedDevice.resource_id,
                                                        ),
                                                    }));
                                                    setSelection({ kind: "hero" });
                                                }}
                                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Guest Display Name
                                        </span>
                                        <input
                                            value={
                                                selectedDevice.label ??
                                                resourceById.get(selectedDevice.resource_id)?.name ??
                                                ""
                                            }
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    allowed_devices: p.allowed_devices.map((d) =>
                                                        d.resource_id === selectedDevice.resource_id
                                                            ? { ...d, label: e.target.value }
                                                            : d,
                                                    ),
                                                }))
                                            }
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>
                                    {selectedDevice.allow_climate ? (
                                        <div className="grid grid-cols-2 gap-2 text-xs">
                                            <label className="space-y-1">
                                                <span className="text-[var(--text-secondary)]">Min °F</span>
                                                <input
                                                    type="number"
                                                    value={selectedDevice.min_temp_f ?? 65}
                                                    onChange={(e) =>
                                                        setCfg((p) => ({
                                                            ...p,
                                                            allowed_devices: p.allowed_devices.map((d) =>
                                                                d.resource_id === selectedDevice.resource_id
                                                                    ? {
                                                                          ...d,
                                                                          min_temp_f: Number(e.target.value),
                                                                      }
                                                                    : d,
                                                            ),
                                                        }))
                                                    }
                                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono"
                                                />
                                            </label>
                                            <label className="space-y-1">
                                                <span className="text-[var(--text-secondary)]">Max °F</span>
                                                <input
                                                    type="number"
                                                    value={selectedDevice.max_temp_f ?? 75}
                                                    onChange={(e) =>
                                                        setCfg((p) => ({
                                                            ...p,
                                                            allowed_devices: p.allowed_devices.map((d) =>
                                                                d.resource_id === selectedDevice.resource_id
                                                                    ? {
                                                                          ...d,
                                                                          max_temp_f: Number(e.target.value),
                                                                      }
                                                                    : d,
                                                            ),
                                                        }))
                                                    }
                                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono"
                                                />
                                            </label>
                                        </div>
                                    ) : (
                                        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3 text-xs">
                                            <div className="flex items-center justify-between">
                                                <span>Allow Power Toggle</span>
                                                <IosSwitch
                                                    checked={selectedDevice.allow_power}
                                                    onChange={(allow_power) =>
                                                        setCfg((p) => ({
                                                            ...p,
                                                            allowed_devices: p.allowed_devices.map((d) =>
                                                                d.resource_id === selectedDevice.resource_id
                                                                    ? { ...d, allow_power }
                                                                    : d,
                                                            ),
                                                        }))
                                                    }
                                                    ariaLabel="Allow Power Toggle"
                                                />
                                            </div>
                                            <div className="flex items-center justify-between">
                                                <span>Allow Brightness Slider</span>
                                                <IosSwitch
                                                    checked={selectedDevice.allow_brightness}
                                                    onChange={(allow_brightness) =>
                                                        setCfg((p) => ({
                                                            ...p,
                                                            allowed_devices: p.allowed_devices.map((d) =>
                                                                d.resource_id === selectedDevice.resource_id
                                                                    ? { ...d, allow_brightness }
                                                                    : d,
                                                            ),
                                                        }))
                                                    }
                                                    ariaLabel="Allow Brightness Slider"
                                                />
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {selection.kind === "wifi" && (
                                <div className="space-y-3">
                                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                                        Guest Wi-Fi Card
                                    </span>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Wi-Fi Network Name (SSID)
                                        </span>
                                        <input
                                            value={cfg.wifi_ssid}
                                            onChange={(e) =>
                                                setCfg((p) => ({ ...p, wifi_ssid: e.target.value }))
                                            }
                                            placeholder="Leave blank to hide card"
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Wi-Fi Password
                                        </span>
                                        <input
                                            value={cfg.wifi_password}
                                            onChange={(e) =>
                                                setCfg((p) => ({ ...p, wifi_password: e.target.value }))
                                            }
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs"
                                        />
                                    </label>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Security Mode
                                        </span>
                                        <select
                                            value={cfg.wifi_security}
                                            onChange={(e) =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    wifi_security:
                                                        e.target.value === "nopass" ? "nopass" : "WPA",
                                                }))
                                            }
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        >
                                            <option value="WPA">WPA / WPA2 / WPA3</option>
                                            <option value="nopass">Open Network (No Password)</option>
                                        </select>
                                    </label>
                                </div>
                            )}

                            {selection.kind === "footer" && (
                                <div className="space-y-3">
                                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                                        Portal Footer
                                    </span>
                                    <label className="block space-y-1 text-xs">
                                        <span className="font-medium text-[var(--text-secondary)]">
                                            Footer Text (clear to hide)
                                        </span>
                                        <input
                                            value={footerText}
                                            onChange={(e) =>
                                                setCfg((p) => ({ ...p, footer_text: e.target.value }))
                                            }
                                            placeholder="Hosted privately on this home network · Powered by Sentinel"
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                                        />
                                    </label>
                                </div>
                            )}
                        </div>
                    )}

                    {/* TAB 2: SECTION ORDER & VISIBILITY */}
                    {inspectorTab === "layout" && (
                        <div className="space-y-3">
                            <p className="text-xs text-[var(--text-muted)]">
                                Reorder or hide sections on your Guest Portal. Changes appear live
                                immediately.
                            </p>
                            <div className="space-y-2">
                                {sectionOrder.map((sec, idx) => {
                                    const hidden = hiddenSet.has(sec);
                                    const meta = SECTION_META[sec];
                                    const count =
                                        sec === "devices"
                                            ? cfg.allowed_devices.length
                                            : sec === "links"
                                              ? cfg.links.length
                                              : sec === "notes"
                                                ? cfg.house_notes.length
                                                : cfg.wifi_ssid.trim()
                                                  ? 1
                                                  : 0;
                                    return (
                                        <div
                                            key={sec}
                                            className={`flex items-center justify-between gap-2 rounded-2xl border p-3 text-xs transition ${
                                                hidden
                                                    ? "border-[var(--border-subtle)]/50 bg-[var(--bg-subtle)]/20 opacity-60"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40"
                                            }`}
                                        >
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                                    <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                    <span>{meta.label}</span>
                                                    <Badge tone="neutral">{count}</Badge>
                                                </div>
                                                <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                                                    {meta.description}
                                                </div>
                                            </div>
                                            <div className="flex shrink-0 items-center gap-1">
                                                <button
                                                    type="button"
                                                    title="Move section up"
                                                    disabled={idx === 0}
                                                    onClick={() => moveSection(idx, -1)}
                                                    className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                                >
                                                    <ArrowUp className="h-3.5 w-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    title="Move section down"
                                                    disabled={idx >= sectionOrder.length - 1}
                                                    onClick={() => moveSection(idx, 1)}
                                                    className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                                >
                                                    <ArrowDown className="h-3.5 w-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    title={hidden ? "Show section" : "Hide section"}
                                                    onClick={() => toggleSectionVisible(sec)}
                                                    className="cursor-pointer rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                >
                                                    {hidden ? (
                                                        <EyeOff className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                    )}
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* TAB 3: ADD NEW CARDS / BLOCKS */}
                    {inspectorTab === "add" && (
                        <div className="space-y-4">
                            <div className="space-y-2">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    House Guide Card Templates
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    {NOTE_TEMPLATES.map((tpl) => {
                                        const Icon = resolveGuestNoteIcon(tpl.icon);
                                        return (
                                            <button
                                                key={tpl.title}
                                                type="button"
                                                onClick={() => addNoteFromTemplate(tpl)}
                                                className="flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-2.5 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/40"
                                            >
                                                <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                <span className="truncate">{tpl.title}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Quick Link / Local Service
                                </div>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    className="w-full"
                                    onClick={addBlankLink}
                                >
                                    <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Add Link Card (Media, Guide, App)
                                </Button>
                            </div>

                            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Room Smart-Home Control
                                </div>
                                <div className="flex gap-2">
                                    <select
                                        value={devicePick}
                                        onChange={(e) => setDevicePick(e.target.value)}
                                        className="h-9 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                                    >
                                        <option value="">Choose light, switch, or thermostat…</option>
                                        {eligibleDevices.map((r) => (
                                            <option key={r.id} value={r.id}>
                                                {r.name} ({r.kind})
                                            </option>
                                        ))}
                                    </select>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={!devicePick}
                                        onClick={() => addDeviceControl(devicePick)}
                                    >
                                        <Plus className="h-3.5 w-3.5" /> Add
                                    </Button>
                                </div>
                            </div>

                            {!cfg.wifi_ssid.trim() && (
                                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Guest Wi-Fi QR Card
                                    </div>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        className="w-full"
                                        onClick={() => {
                                            setCfg((p) => ({
                                                ...p,
                                                wifi_ssid: "Guest-WiFi",
                                                hidden_sections: (p.hidden_sections ?? []).filter(
                                                    (s) => s !== "wifi",
                                                ),
                                            }));
                                            selectBlock({ kind: "wifi" });
                                        }}
                                    >
                                        <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        Enable Guest Wi-Fi Card
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
