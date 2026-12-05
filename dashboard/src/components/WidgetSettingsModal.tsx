import { useRef, useState, type ChangeEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, MapPin, Search, Trash2, Upload } from "lucide-react";
import { sentinelQueries, type WidgetInstance } from "../api/client";
import { SentinelLogo } from "./SentinelLogo";
import { resizeWorkspaceIconToDataUrl } from "../widgets/HeroWidgets";
import { getWidgetMeta } from "../widgets/registry";
import { Button, ModalDialog } from "./ui";

const SPAN_OPTIONS = [
    { value: 3, label: "1/4" },
    { value: 4, label: "1/3" },
    { value: 6, label: "1/2" },
    { value: 8, label: "2/3" },
    { value: 12, label: "Full" },
];

const TIMEZONE_OPTIONS = [
    { value: "", label: "None" },
    { value: "UTC", label: "UTC" },
    { value: "America/New_York", label: "New York (ET)" },
    { value: "America/Chicago", label: "Chicago (CT)" },
    { value: "America/Denver", label: "Denver (MT)" },
    { value: "America/Los_Angeles", label: "Los Angeles (PT)" },
    { value: "Europe/London", label: "London (GMT/BST)" },
    { value: "Europe/Berlin", label: "Berlin (CET)" },
    { value: "Asia/Tokyo", label: "Tokyo (JST)" },
];

interface GeoResult {
    name: string;
    admin1?: string;
    country?: string;
    latitude: number;
    longitude: number;
}

export function WidgetSettingsModal({
    widget,
    onClose,
    onSave,
}: {
    widget: WidgetInstance;
    onClose: () => void;
    onSave: (updated: WidgetInstance) => void;
}) {
    const meta = getWidgetMeta(widget.widget_type);
    const [title, setTitle] = useState(widget.title ?? meta.name);
    const [colSpan, setColSpan] = useState(widget.col_span);
    const [presentation, setPresentation] = useState(widget.presentation || "medium");
    const [config, setConfig] = useState<Record<string, unknown>>({ ...widget.config });

    // City search for Weather widget
    const [cityQuery, setCityQuery] = useState("");
    const [cityResults, setCityResults] = useState<GeoResult[]>([]);
    const [cityBusy, setCityBusy] = useState(false);

    // Icon upload for Workspace Identity widget
    const iconInputRef = useRef<HTMLInputElement>(null);
    const [iconError, setIconError] = useState<string | null>(null);

    const handleIconUpload = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        if (!file.type.startsWith("image/")) {
            setIconError("Please select an image file (PNG, JPEG, WebP, or SVG).");
            return;
        }
        setIconError(null);
        try {
            const dataUrl = await resizeWorkspaceIconToDataUrl(file);
            patchConfig({ icon_data_url: dataUrl });
        } catch (err) {
            setIconError(err instanceof Error ? err.message : "Could not process icon image");
        }
    };

    const { data: feeds = [] } = useQuery({
        ...sentinelQueries.feeds(),
        enabled: widget.widget_type === "rss_feed",
    });

    const patchConfig = (patch: Record<string, unknown>) => {
        setConfig((prev) => ({ ...prev, ...patch }));
    };

    const searchCities = async () => {
        if (!cityQuery.trim()) return;
        setCityBusy(true);
        try {
            const resp = await fetch(
                `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
                    cityQuery.trim(),
                )}&count=5&language=en&format=json`,
            );
            const data = (await resp.json()) as { results?: GeoResult[] };
            setCityResults(data.results ?? []);
        } catch {
            setCityResults([]);
        } finally {
            setCityBusy(false);
        }
    };

    const handleSave = () => {
        onSave({
            ...widget,
            title: title.trim() || meta.name,
            col_span: colSpan,
            presentation,
            config,
        });
        onClose();
    };

    return (
        <ModalDialog
            open
            size="md"
            onOpenChange={(o) => !o && onClose()}
            title={`Configure ${meta.name}`}
            description="Customize title, grid width, display density, and widget-specific behavior."
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" onClick={handleSave}>
                        Apply Changes
                    </Button>
                </>
            }
        >
            <div className="space-y-4 text-xs">
                <label className="block">
                    <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                        Widget Title
                    </span>
                    <input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>

                <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Desktop Grid Width
                        </span>
                        <div className="grid grid-cols-5 gap-1">
                            {SPAN_OPTIONS.map((opt) => (
                                <button
                                    key={opt.value}
                                    type="button"
                                    onClick={() => setColSpan(opt.value)}
                                    className={`h-9 cursor-pointer rounded-[var(--radius-sm)] border font-mono text-xs font-medium transition-colors ${
                                        colSpan === opt.value
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div>
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Presentation
                        </span>
                        <div className="grid grid-cols-3 gap-1">
                            {["compact", "medium", "expanded"].map((mode) => (
                                <button
                                    key={mode}
                                    type="button"
                                    onClick={() => setPresentation(mode)}
                                    className={`h-9 cursor-pointer rounded-[var(--radius-sm)] border text-xs font-medium capitalize transition-colors ${
                                        presentation === mode
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                    }`}
                                >
                                    {mode}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>

                {/* Workspace Identity Settings */}
                {widget.widget_type === "workspace_brand" && (
                    <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5">
                        <div className="font-semibold text-[var(--text-primary)]">
                            Workspace Branding &amp; Icon
                        </div>
                        <div className="flex items-center gap-3.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] p-3">
                            <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                                {typeof config.icon_data_url === "string" &&
                                config.icon_data_url.startsWith("data:image/") ? (
                                    <img
                                        src={config.icon_data_url}
                                        alt="Workspace icon preview"
                                        className="h-full w-full object-cover"
                                    />
                                ) : (
                                    <SentinelLogo size={32} />
                                )}
                            </div>
                            <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="text-[12px] font-medium text-[var(--text-primary)]">
                                    Custom Icon (optional)
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    Defaults to the Sentinel emblem. Upload a square photo or house crest.
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => iconInputRef.current?.click()}
                                    >
                                        <Upload className="h-3.5 w-3.5" />
                                        {config.icon_data_url ? "Replace Icon" : "Upload Icon"}
                                    </Button>
                                    {Boolean(config.icon_data_url) && (
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => patchConfig({ icon_data_url: "" })}
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                            Use Sentinel Default
                                        </Button>
                                    )}
                                </div>
                                {iconError && (
                                    <div className="text-[11px] text-[var(--status-err)]">{iconError}</div>
                                )}
                            </div>
                            <input
                                ref={iconInputRef}
                                type="file"
                                accept="image/*"
                                onChange={(e) => void handleIconUpload(e)}
                                className="hidden"
                            />
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block">
                                <span className="mb-1 block text-[var(--text-muted)]">
                                    Display Name (blank = workspace name)
                                </span>
                                <input
                                    value={String(config.name ?? "")}
                                    onChange={(e) => patchConfig({ name: e.target.value })}
                                    placeholder="e.g. Home Command"
                                    className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
                                />
                            </label>
                            <label className="block">
                                <span className="mb-1 block text-[var(--text-muted)]">
                                    Custom Tagline (blank = greeting)
                                </span>
                                <input
                                    value={String(config.subtitle ?? "")}
                                    onChange={(e) => patchConfig({ subtitle: e.target.value })}
                                    placeholder="e.g. Good afternoon"
                                    className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
                                />
                            </label>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
                            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                                <input
                                    type="checkbox"
                                    checked={config.show_greeting !== false}
                                    onChange={(e) => patchConfig({ show_greeting: e.target.checked })}
                                />
                                Show time-of-day greeting when tagline is empty
                            </label>
                            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                                {(
                                    [
                                        { id: "framed", label: "Framed" },
                                        { id: "plain", label: "Plain" },
                                    ] as const
                                ).map((opt) => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => patchConfig({ icon_style: opt.id })}
                                        className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium ${
                                            (config.icon_style ?? "framed") === opt.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-muted)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                )}

                {/* Flip Calendar Settings */}
                {widget.widget_type === "flip_calendar" && (
                    <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5">
                        <div className="font-semibold text-[var(--text-primary)]">
                            Flip Calendar Appearance
                        </div>
                        <div>
                            <span className="mb-1.5 block text-[var(--text-muted)]">Top Banner Style</span>
                            <div className="grid grid-cols-3 gap-1.5">
                                {(
                                    [
                                        { id: "crimson", label: "Classic Crimson" },
                                        { id: "accent", label: "Theme Accent" },
                                        { id: "graphite", label: "Graphite" },
                                    ] as const
                                ).map((opt) => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => patchConfig({ calendar_style: opt.id })}
                                        className={`h-9 cursor-pointer rounded-[var(--radius-sm)] border text-xs font-medium transition-colors ${
                                            (config.calendar_style ?? "crimson") === opt.id
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="flex flex-wrap gap-4 pt-0.5">
                            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                                <input
                                    type="checkbox"
                                    checked={config.show_week !== false}
                                    onChange={(e) => patchConfig({ show_week: e.target.checked })}
                                />
                                Show week number
                            </label>
                            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                                <input
                                    type="checkbox"
                                    checked={Boolean(config.show_time)}
                                    onChange={(e) => patchConfig({ show_time: e.target.checked })}
                                />
                                Show live time
                            </label>
                        </div>
                    </div>
                )}

                {/* Weather Widget Settings */}
                {widget.widget_type === "weather" && (
                    <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5">
                        <div className="font-semibold text-[var(--text-primary)]">Location & Units</div>
                        <div className="flex gap-2">
                            <div className="relative min-w-0 flex-1">
                                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    value={cityQuery}
                                    onChange={(e) => setCityQuery(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            void searchCities();
                                        }
                                    }}
                                    placeholder="Search city (e.g., Austin, London, Tokyo)…"
                                    className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3 pl-8 text-xs text-[var(--text-primary)]"
                                />
                            </div>
                            <Button size="sm" disabled={cityBusy} onClick={() => void searchCities()}>
                                {cityBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Find"}
                            </Button>
                        </div>
                        {cityResults.length > 0 && (
                            <div className="divide-y divide-[var(--border-subtle)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                                {cityResults.map((r, idx) => (
                                    <button
                                        key={`${r.name}-${idx}`}
                                        type="button"
                                        onClick={() => {
                                            patchConfig({
                                                label: [r.name, r.admin1].filter(Boolean).join(", "),
                                                latitude: r.latitude,
                                                longitude: r.longitude,
                                            });
                                            setCityResults([]);
                                            setCityQuery("");
                                        }}
                                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--bg-hover)]"
                                    >
                                        <span className="flex items-center gap-2 text-[var(--text-primary)]">
                                            <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            {[r.name, r.admin1, r.country].filter(Boolean).join(", ")}
                                        </span>
                                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                            {r.latitude.toFixed(2)}, {r.longitude.toFixed(2)}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block">
                                <span className="mb-1 block text-[var(--text-muted)]">Display Label</span>
                                <input
                                    value={String(config.label ?? "Home")}
                                    onChange={(e) => patchConfig({ label: e.target.value })}
                                    className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                                />
                            </label>
                            <div>
                                <span className="mb-1 block text-[var(--text-muted)]">Temperature Unit</span>
                                <div className="grid grid-cols-2 gap-1">
                                    {(["F", "C"] as const).map((u) => (
                                        <button
                                            key={u}
                                            type="button"
                                            onClick={() => patchConfig({ unit: u })}
                                            className={`h-9 cursor-pointer rounded-[var(--radius-sm)] border font-mono text-xs font-medium ${
                                                (config.unit ?? "F") === u
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                            }`}
                                        >
                                            °{u}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Clock Widget Settings */}
                {widget.widget_type === "clock" && (
                    <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5">
                        <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-[var(--text-primary)]">
                            <input
                                type="checkbox"
                                checked={Boolean(config.show_seconds)}
                                onChange={(e) => patchConfig({ show_seconds: e.target.checked })}
                            />
                            Show live seconds
                        </label>
                        <label className="block">
                            <span className="mb-1 block text-[var(--text-muted)]">Secondary Timezone</span>
                            <select
                                value={String(config.secondary_tz ?? "UTC")}
                                onChange={(e) => patchConfig({ secondary_tz: e.target.value })}
                                className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                            >
                                {TIMEZONE_OPTIONS.map((tz) => (
                                    <option key={tz.value} value={tz.value}>
                                        {tz.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                )}

                {/* App Grid / Bookmarks Settings */}
                {(widget.widget_type === "app_grid" ||
                    widget.widget_type === "bookmarks" ||
                    widget.widget_type === "favorites" ||
                    widget.widget_type === "recent_apps") && (
                    <div className="grid gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 sm:grid-cols-2">
                        <label className="block">
                            <span className="mb-1 block text-[var(--text-muted)]">
                                Filter by Group (optional)
                            </span>
                            <input
                                value={String(config.group_name ?? "")}
                                onChange={(e) => patchConfig({ group_name: e.target.value })}
                                placeholder="All groups"
                                className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                            />
                        </label>
                        <label className="block">
                            <span className="mb-1 block text-[var(--text-muted)]">Max Items</span>
                            <input
                                type="number"
                                min={4}
                                max={48}
                                value={Number(config.max_items ?? 16)}
                                onChange={(e) => patchConfig({ max_items: Number(e.target.value) })}
                                className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs"
                            />
                        </label>
                        {widget.widget_type === "app_grid" && (
                            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)] sm:col-span-2">
                                <input
                                    type="checkbox"
                                    checked={Boolean(config.favorites_only)}
                                    onChange={(e) => patchConfig({ favorites_only: e.target.checked })}
                                />
                                Show favorite apps only
                            </label>
                        )}
                    </div>
                )}

                {/* RSS Feed Settings */}
                {widget.widget_type === "rss_feed" && (
                    <div className="grid gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 sm:grid-cols-2">
                        <label className="block">
                            <span className="mb-1 block text-[var(--text-muted)]">Source Feed</span>
                            <select
                                value={String(config.feed_id ?? "")}
                                onChange={(e) => patchConfig({ feed_id: e.target.value })}
                                className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                            >
                                <option value="">All Subscribed Feeds</option>
                                {feeds.map((f) => (
                                    <option key={f.id} value={f.id}>
                                        {f.title}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="block">
                            <span className="mb-1 block text-[var(--text-muted)]">Max Articles</span>
                            <input
                                type="number"
                                min={3}
                                max={25}
                                value={Number(config.max_items ?? 8)}
                                onChange={(e) => patchConfig({ max_items: Number(e.target.value) })}
                                className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs"
                            />
                        </label>
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)] sm:col-span-2">
                            <input
                                type="checkbox"
                                checked={Boolean(config.unread_only)}
                                onChange={(e) => patchConfig({ unread_only: e.target.checked })}
                            />
                            Show unread articles only
                        </label>
                    </div>
                )}

                {/* Search Bar Settings */}
                {widget.widget_type === "search_bar" && (
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Placeholder Text
                        </span>
                        <input
                            value={String(config.placeholder ?? "")}
                            onChange={(e) => patchConfig({ placeholder: e.target.value })}
                            placeholder="Search web (g:, gh:, ddg:) or open URL…"
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-xs"
                        />
                    </label>
                )}

                {/* Scratchpad Content Settings */}
                {widget.widget_type === "markdown_notes" && (
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Markdown Content
                        </span>
                        <textarea
                            rows={7}
                            value={String(config.content ?? "")}
                            onChange={(e) => patchConfig({ content: e.target.value })}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 font-mono text-xs text-[var(--text-primary)]"
                        />
                    </label>
                )}

                {/* Quick Controls Settings */}
                {widget.widget_type === "quick_controls" && (
                    <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5">
                        <div className="font-semibold text-[var(--text-primary)]">Quick Controls Options</div>
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                            <input
                                type="checkbox"
                                checked={config.show_sliders !== false}
                                onChange={(e) => patchConfig({ show_sliders: e.target.checked })}
                            />
                            Show inline brightness sliders on dimmable lights &amp; rooms
                        </label>
                        <p className="text-[11px] text-[var(--text-muted)]">
                            Tip: Tap &ldquo;Edit Devices&rdquo; directly on the widget anytime to pin, remove,
                            or reorder devices without entering Edit Mode.
                        </p>
                    </div>
                )}

                {/* Cameras Settings */}
                {widget.widget_type === "camera_previews" && (
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Max Cameras Displayed
                        </span>
                        <input
                            type="number"
                            min={1}
                            max={8}
                            value={Number(config.max_cameras ?? 4)}
                            onChange={(e) => patchConfig({ max_cameras: Number(e.target.value) })}
                            className="h-10 w-32 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 font-mono text-xs"
                        />
                    </label>
                )}
            </div>
        </ModalDialog>
    );
}
