import { useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Download, Globe, Search, Sparkles, Upload } from "lucide-react";
import { api, type IconRef } from "../api/client";
import {
    AppIcon,
    CURATED_ICON_CATALOG,
    LUCIDE_ICON_MAP,
    suggestIconFromNameAndUrl,
} from "../icons/iconCatalog";
import { Badge, Button } from "./ui";
import { useTheme } from "../theme/useTheme";

type PickerTab = "favicon" | "catalog" | "lucide" | "upload" | "monogram" | "emoji";

const EMOJI_PRESETS = [
    "🏠",
    "🖥️",
    "🚀",
    "⚡",
    "🔒",
    "📡",
    "📷",
    "📰",
    "🎬",
    "🎵",
    "📚",
    "🛠️",
    "☁️",
    "💾",
    "🌐",
    "🧭",
    "🤖",
    "📊",
    "💬",
    "📧",
    "📅",
    "🎮",
    "🧪",
    "🎨",
];

const LUCIDE_NAMES = Object.keys(LUCIDE_ICON_MAP).sort();

function describeIcon(icon: IconRef): string {
    switch (icon.kind) {
        case "favicon":
            return icon.cached_hash ? `site favicon (cached)` : `auto site favicon (inherited on save)`;
        case "catalog":
            return `${icon.source}/${icon.slug}`;
        case "asset":
            return `uploaded/${icon.hash.slice(0, 10)}`;
        case "monogram":
            return `monogram/${icon.text}`;
        case "emoji":
            return `emoji/${icon.value}`;
    }
}

export function IconPicker({
    value,
    onChange,
    appName = "",
    appUrl = "",
}: {
    value: IconRef;
    onChange: (next: IconRef) => void;
    appName?: string;
    appUrl?: string;
}) {
    const { activeTheme } = useTheme();
    const [tab, setTab] = useState<PickerTab>(value.kind === "favicon" ? "favicon" : "catalog");
    const [search, setSearch] = useState("");
    const [remoteUrl, setRemoteUrl] = useState("");
    const [allowLan, setAllowLan] = useState(true);
    const [statusMsg, setStatusMsg] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [monogramText, setMonogramText] = useState(
        value.kind === "monogram" ? value.text : appName.slice(0, 2).toUpperCase() || "SN",
    );
    const [monogramColor, setMonogramColor] = useState(
        value.kind === "monogram" && value.color ? value.color : activeTheme.palette.accent,
    );

    const scrollParentRef = useRef<HTMLDivElement>(null);
    const q = search.trim().toLowerCase();

    const filteredCatalog = CURATED_ICON_CATALOG.filter(
        (item) =>
            !q ||
            item.label.toLowerCase().includes(q) ||
            item.slug.toLowerCase().includes(q) ||
            item.category.toLowerCase().includes(q) ||
            item.keywords.some((k) => k.includes(q)),
    );

    const filteredLucide = LUCIDE_NAMES.filter((name) => !q || name.includes(q));

    const itemsCount = tab === "catalog" ? filteredCatalog.length : filteredLucide.length;
    const cols = 3;
    const rowCount = Math.ceil(itemsCount / cols);

    const virtualizer = useVirtualizer({
        count: rowCount,
        getScrollElement: () => scrollParentRef.current,
        estimateSize: () => 52,
        overscan: 4,
    });

    const handleFileUpload = async (file: File | null) => {
        if (!file) return;
        setBusy(true);
        setStatusMsg(null);
        try {
            const buf = await file.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let binary = "";
            for (const b of bytes) {
                binary += String.fromCharCode(b);
            }
            const base64 = btoa(binary);
            const rec = await api.uploadAsset(file.type || "image/png", base64);
            onChange({ kind: "asset", hash: rec.hash });
            setStatusMsg(`Uploaded & sanitized (${rec.mime_type})`);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : "Upload failed");
        } finally {
            setBusy(false);
        }
    };

    const handleFetchFavicon = async (explicitUrl?: string) => {
        const rawTarget = (explicitUrl ?? remoteUrl).trim() || appUrl.trim();
        if (!rawTarget) return;
        setBusy(true);
        setStatusMsg(null);
        try {
            const normalized =
                rawTarget.startsWith("http://") || rawTarget.startsWith("https://")
                    ? rawTarget
                    : `https://${rawTarget}`;
            const rec = await api.fetchRemoteIcon(normalized, allowLan);
            onChange({ kind: "favicon", site_url: normalized, cached_hash: rec.hash });
            setStatusMsg("Fetched & cached site favicon locally");
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : "Could not fetch favicon");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                    <AppIcon icon={value} size="md" fallbackName={appName} />
                    <div className="text-xs">
                        <div className="font-medium text-[var(--text-primary)]">Icon</div>
                        <div className="font-mono text-[11px] text-[var(--text-muted)]">
                            {describeIcon(value)}
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-1.5">
                    {appUrl && (
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void handleFetchFavicon(appUrl)}
                        >
                            <Globe className="h-3.5 w-3.5" /> Preview Favicon
                        </Button>
                    )}
                    {(appName || appUrl) && (
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => onChange(suggestIconFromNameAndUrl(appName, appUrl))}
                        >
                            <Sparkles className="h-3.5 w-3.5" /> Match Brand
                        </Button>
                    )}
                </div>
            </div>

            <div className="flex flex-wrap gap-1 border-b border-[var(--border-subtle)] pb-2">
                {(
                    [
                        { id: "favicon", label: "Auto Favicon" },
                        { id: "catalog", label: "Brands" },
                        { id: "lucide", label: "Lucide" },
                        { id: "upload", label: "Upload / URL" },
                        { id: "monogram", label: "Monogram" },
                        { id: "emoji", label: "Emoji" },
                    ] as Array<{ id: PickerTab; label: string }>
                ).map((t) => (
                    <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                            setTab(t.id);
                            if (t.id === "favicon") {
                                onChange({
                                    kind: "favicon",
                                    site_url: appUrl.trim(),
                                    cached_hash: value.kind === "favicon" ? value.cached_hash : null,
                                });
                            }
                        }}
                        className={`cursor-pointer rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium transition-colors ${
                            tab === t.id
                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            {tab === "favicon" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs">
                    <div className="min-w-0 flex-1 text-[var(--text-secondary)]">
                        Sentinel automatically discovers & caches the site&apos;s favicon (including
                        self-hosted LAN apps) when you save.
                    </div>
                    {appUrl && (
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => void handleFetchFavicon(appUrl)}
                        >
                            <Download className="h-3.5 w-3.5" /> {busy ? "Fetching…" : "Fetch Now"}
                        </Button>
                    )}
                </div>
            )}

            {(tab === "catalog" || tab === "lucide") && (
                <div className="space-y-2">
                    <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder={
                                tab === "catalog"
                                    ? "Search Proxmox, UniFi, Grafana, Immich, GitHub…"
                                    : "Search Lucide vector icons…"
                            }
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 pr-3 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                        />
                    </div>
                    <div
                        ref={scrollParentRef}
                        className="h-44 overflow-y-auto overscroll-contain rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
                    >
                        <div
                            style={{
                                height: `${virtualizer.getTotalSize()}px`,
                                position: "relative",
                                width: "100%",
                            }}
                        >
                            {virtualizer.getVirtualItems().map((vRow) => {
                                const start = vRow.index * cols;
                                return (
                                    <div
                                        key={vRow.key}
                                        style={{
                                            position: "absolute",
                                            top: 0,
                                            left: 0,
                                            width: "100%",
                                            height: `${vRow.size}px`,
                                            transform: `translateY(${vRow.start}px)`,
                                        }}
                                        className="grid grid-cols-3 gap-1.5 pb-1.5"
                                    >
                                        {Array.from({ length: cols }).map((_, offset) => {
                                            const idx = start + offset;
                                            if (tab === "catalog") {
                                                const item = filteredCatalog[idx];
                                                if (!item) return null;
                                                const ref: IconRef = {
                                                    kind: "catalog",
                                                    source: item.pack,
                                                    slug: item.slug,
                                                };
                                                const selected =
                                                    value.kind === "catalog" && value.slug === item.slug;
                                                return (
                                                    <button
                                                        key={`${item.pack}-${item.slug}`}
                                                        type="button"
                                                        onClick={() => onChange(ref)}
                                                        className={`flex cursor-pointer items-center gap-2 overflow-hidden rounded-[var(--radius-sm)] border px-2 py-1 text-left transition-colors ${
                                                            selected
                                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                                                : "border-transparent hover:bg-[var(--bg-hover)]"
                                                        }`}
                                                    >
                                                        <AppIcon icon={ref} size="sm" />
                                                        <span className="truncate text-xs text-[var(--text-primary)]">
                                                            {item.label}
                                                        </span>
                                                    </button>
                                                );
                                            }
                                            const name = filteredLucide[idx];
                                            if (!name) return null;
                                            const ref: IconRef = {
                                                kind: "catalog",
                                                source: "lucide",
                                                slug: name,
                                            };
                                            const selected =
                                                value.kind === "catalog" &&
                                                value.source === "lucide" &&
                                                value.slug === name;
                                            return (
                                                <button
                                                    key={name}
                                                    type="button"
                                                    onClick={() => onChange(ref)}
                                                    className={`flex cursor-pointer items-center gap-2 overflow-hidden rounded-[var(--radius-sm)] border px-2 py-1 text-left transition-colors ${
                                                        selected
                                                            ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                                            : "border-transparent hover:bg-[var(--bg-hover)]"
                                                    }`}
                                                >
                                                    <AppIcon icon={ref} size="sm" />
                                                    <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                                                        {name}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            {tab === "upload" && (
                <div className="space-y-2.5 text-xs">
                    <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-3">
                        <label className="flex cursor-pointer items-center justify-between gap-2">
                            <span className="flex items-center gap-2 text-[var(--text-secondary)]">
                                <Upload className="h-4 w-4 text-[var(--accent)]" />
                                Upload SVG, PNG, WebP, or ICO (auto-sanitized)
                            </span>
                            <input
                                type="file"
                                accept=".svg,.png,.webp,.ico,.jpg,.jpeg,image/*"
                                disabled={busy}
                                onChange={(e) => void handleFileUpload(e.target.files?.[0] ?? null)}
                                className="hidden"
                            />
                            <Badge tone="accent">Browse</Badge>
                        </label>
                    </div>

                    <div className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                        <div className="font-medium text-[var(--text-primary)]">
                            Fetch Favicon or Image URL
                        </div>
                        <div className="flex gap-2">
                            <input
                                value={remoteUrl}
                                onChange={(e) => setRemoteUrl(e.target.value)}
                                placeholder={appUrl || "https://example.com or direct SVG/PNG URL"}
                                className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                            />
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={busy}
                                onClick={() => void handleFetchFavicon()}
                            >
                                <Download className="h-3.5 w-3.5" /> Fetch
                            </Button>
                        </div>
                        <label className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                            <input
                                type="checkbox"
                                checked={allowLan}
                                onChange={(e) => setAllowLan(e.target.checked)}
                            />
                            Allow local LAN target (loopback & metadata always blocked)
                        </label>
                    </div>
                </div>
            )}

            {tab === "monogram" && (
                <div className="flex flex-wrap items-end gap-3 text-xs">
                    <div>
                        <label className="mb-1 block text-[var(--text-muted)]">Letters (1–2)</label>
                        <input
                            maxLength={2}
                            value={monogramText}
                            onChange={(e) => {
                                const text = e.target.value.toUpperCase();
                                setMonogramText(text);
                                if (text.trim()) {
                                    onChange({
                                        kind: "monogram",
                                        text: text.trim(),
                                        color: monogramColor,
                                    });
                                }
                            }}
                            className="w-20 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono uppercase"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-[var(--text-muted)]">Tint Color</label>
                        <input
                            type="color"
                            value={monogramColor}
                            onChange={(e) => {
                                setMonogramColor(e.target.value);
                                onChange({
                                    kind: "monogram",
                                    text: monogramText.trim() || "SN",
                                    color: e.target.value,
                                });
                            }}
                            className="h-8 w-12 cursor-pointer rounded border border-[var(--border-subtle)] bg-transparent"
                        />
                    </div>
                </div>
            )}

            {tab === "emoji" && (
                <div className="grid grid-cols-8 gap-1.5 sm:grid-cols-12">
                    {EMOJI_PRESETS.map((em) => (
                        <button
                            key={em}
                            type="button"
                            onClick={() => onChange({ kind: "emoji", value: em })}
                            className={`flex h-9 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border text-lg transition-transform active:scale-95 hover:bg-[var(--bg-hover)] ${
                                value.kind === "emoji" && value.value === em
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                    : "border-transparent bg-[var(--bg-surface)]"
                            }`}
                        >
                            {em}
                        </button>
                    ))}
                </div>
            )}

            {statusMsg && <div className="text-[11px] text-[var(--accent)]">{statusMsg}</div>}
        </div>
    );
}
