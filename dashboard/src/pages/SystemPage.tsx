import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Download, Palette, Pencil, Plus, RotateCcw, Search, Sparkles, Trash2, Upload } from "lucide-react";
import { api, type SentinelConfigBundle } from "../api/client";
import { Badge, Button, MetricStrip, ModalDialog, Section, formatBytes } from "../components/ui";
import { GuestPortalAdminCard } from "../components/GuestPortalAdminCard";
import { HouseholdPresenceCard } from "../components/HouseholdPresenceCard";
import { HouseholdUsersCard } from "../components/HouseholdUsersCard";
import { OnboardingWizard } from "../components/OnboardingWizard";
import { PwaAppCard } from "../components/PwaManager";
import { RolesManagerCard } from "../components/RolesManagerCard";
import { SynologyBackupCard } from "../components/SynologyBackupCard";
import {
    DEFAULT_SEARCH_ENGINES,
    SUGGESTED_SEARCH_PRESETS,
    formatSearchUrl,
    normalizePrefix,
    useSearchEngines,
    type SearchEngineShortcut,
} from "../search/searchEngines";
import { useTheme } from "../theme/useTheme";

export function SystemPage() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { activeTheme, allThemes, selectTheme } = useTheme();
    const { config: searchConfig, engines: searchEngines, save: saveSearchConfig } = useSearchEngines();
    const { data: diag } = useQuery({
        queryKey: ["system-diagnostics"],
        queryFn: api.systemDiagnostics,
    });
    const [activeTab, setActiveTab] = useState<"people" | "guest" | "appearance" | "backups" | "advanced">(
        "people",
    );
    const [notice, setNotice] = useState<string | null>(null);
    const [importOpen, setImportOpen] = useState(false);
    const [setupGuideOpen, setSetupGuideOpen] = useState(false);
    const [bundleText, setBundleText] = useState("");

    // Search shortcut editor state
    const [shortcutEditorOpen, setShortcutEditorOpen] = useState(false);
    const [editingOrigPrefix, setEditingOrigPrefix] = useState<string | null>(null);
    const [shortcutPrefix, setShortcutPrefix] = useState("");
    const [shortcutName, setShortcutName] = useState("");
    const [shortcutUrl, setShortcutUrl] = useState("");
    const [shortcutError, setShortcutError] = useState<string | null>(null);

    const openNewShortcut = () => {
        setEditingOrigPrefix(null);
        setShortcutPrefix("");
        setShortcutName("");
        setShortcutUrl("https://");
        setShortcutError(null);
        setShortcutEditorOpen(true);
    };

    const openEditShortcut = (eng: SearchEngineShortcut) => {
        setEditingOrigPrefix(eng.prefix);
        setShortcutPrefix(eng.prefix);
        setShortcutName(eng.name);
        setShortcutUrl(eng.url);
        setShortcutError(null);
        setShortcutEditorOpen(true);
    };

    const handleSaveShortcut = (e: React.FormEvent) => {
        e.preventDefault();
        const cleanPrefix = normalizePrefix(shortcutPrefix);
        const cleanName = shortcutName.trim();
        const cleanUrl = shortcutUrl.trim();
        if (!cleanPrefix) {
            setShortcutError("Prefix is required (letters, numbers, - or _).");
            return;
        }
        if (!cleanName) {
            setShortcutError("Display name is required.");
            return;
        }
        if (!/^https?:\/\//i.test(cleanUrl)) {
            setShortcutError("URL template must start with http:// or https://");
            return;
        }
        const conflict = searchEngines.some(
            (eng) => eng.prefix === cleanPrefix && eng.prefix !== editingOrigPrefix,
        );
        if (conflict) {
            setShortcutError(`Shortcut "${cleanPrefix}:" already exists.`);
            return;
        }
        const nextEntry: SearchEngineShortcut = {
            prefix: cleanPrefix,
            name: cleanName,
            url: cleanUrl,
        };
        const nextEngines = editingOrigPrefix
            ? searchEngines.map((eng) => (eng.prefix === editingOrigPrefix ? nextEntry : eng))
            : [...searchEngines, nextEntry];
        const nextDefault =
            editingOrigPrefix && searchConfig.default_engine === editingOrigPrefix
                ? cleanPrefix
                : searchConfig.default_engine;
        saveSearchConfig({
            ...searchConfig,
            default_engine: nextDefault,
            engines: nextEngines,
        });
        setShortcutEditorOpen(false);
        setNotice(`Saved search shortcut "${cleanPrefix}:" (${cleanName}).`);
    };

    const handleAddPreset = (preset: SearchEngineShortcut) => {
        if (searchEngines.some((e) => e.prefix === preset.prefix)) return;
        saveSearchConfig({
            ...searchConfig,
            engines: [...searchEngines, preset],
        });
        setNotice(`Added "${preset.prefix}:" (${preset.name}) search shortcut.`);
    };

    const handleDeleteShortcut = (prefix: string) => {
        const remaining = searchEngines.filter((e) => e.prefix !== prefix);
        if (remaining.length === 0) return;
        saveSearchConfig({
            ...searchConfig,
            default_engine:
                searchConfig.default_engine === prefix
                    ? (remaining[0]?.prefix ?? "ddg")
                    : searchConfig.default_engine,
            engines: remaining,
        });
        setNotice(`Removed search shortcut "${prefix}:".`);
    };

    const backupMut = useMutation({
        mutationFn: api.createBackup,
        onSuccess: (res) => {
            setNotice(`Online SQLite backup created at ${res.path} (${formatBytes(res.size_bytes)})`);
        },
    });

    const importBundleMut = useMutation({
        mutationFn: async () => {
            const parsed = JSON.parse(bundleText) as SentinelConfigBundle;
            return api.importConfigBundle(parsed);
        },
        onSuccess: (counts) => {
            setImportOpen(false);
            setBundleText("");
            setNotice(
                `Imported ${counts.imported_workspaces ?? 0} workspaces, ${counts.imported_apps ?? 0} apps, ${counts.imported_feeds ?? 0} feeds, ${counts.imported_themes ?? 0} themes.`,
            );
            void queryClient.invalidateQueries();
        },
        onError: (err) => setNotice(err instanceof Error ? err.message : "Invalid config bundle"),
    });

    const handleExportBundle = async () => {
        const bundle = await api.exportConfigBundle();
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `sentinel-config-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        setNotice("Exported secret-free Sentinel workspace & launcher configuration bundle.");
    };

    const quickThemes = allThemes.filter((t) =>
        [
            "gruvbox-dark-medium",
            "gruvbox-light-medium",
            "catppuccin-mocha",
            "tokyo-night",
            "nord",
            "dracula",
            "rose-pine",
            "high-contrast-dark",
        ].includes(t.id),
    );

    return (
        <div className="mx-auto max-w-5xl space-y-5 pb-8">
            {/* Clean Native Settings Header + Segmented Tabs */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                    <h1 className="hidden text-[26px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                        Settings
                    </h1>
                    <Button size="sm" variant="secondary" onClick={() => setSetupGuideOpen(true)}>
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Setup Guide
                    </Button>
                </div>

                <div className="grid grid-cols-5 gap-1 rounded-2xl bg-[var(--bg-subtle)] p-1 sm:inline-flex">
                    {(
                        [
                            { id: "people", label: "People" },
                            { id: "guest", label: "Guest Portal" },
                            { id: "appearance", label: "Themes" },
                            { id: "backups", label: "Backups" },
                            { id: "advanced", label: "Advanced" },
                        ] as const
                    ).map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => setActiveTab(tab.id)}
                            className={`min-h-[38px] cursor-pointer rounded-xl px-3.5 text-[13px] font-semibold transition active:scale-[0.98] ${
                                activeTab === tab.id
                                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>
            </div>

            {notice && (
                <div className="rounded-2xl bg-[var(--status-ok-bg)] px-4 py-2.5 text-[13px] text-[var(--status-ok)]">
                    {notice}
                </div>
            )}

            {activeTab === "people" && (
                <div className="space-y-5">
                    <HouseholdUsersCard />
                    <RolesManagerCard />
                    <HouseholdPresenceCard />
                    <PwaAppCard />
                </div>
            )}

            {activeTab === "guest" && <GuestPortalAdminCard />}

            {activeTab === "appearance" && (
                <Section
                    title="Appearance & Themes"
                    subtitle={`Active: ${activeTheme.name} (${activeTheme.mode})`}
                    actions={
                        <Link
                            to="/themes"
                            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                            <Palette className="h-3.5 w-3.5" /> All Themes ({allThemes.length}) →
                        </Link>
                    }
                >
                    <div className="flex flex-wrap gap-2">
                        {quickThemes.map((t) => (
                            <Button
                                key={t.id}
                                size="sm"
                                variant={activeTheme.id === t.id ? "primary" : "secondary"}
                                onClick={() => selectTheme(t.id)}
                            >
                                {t.name}
                            </Button>
                        ))}
                    </div>
                </Section>
            )}

            {activeTab === "backups" && (
                <div className="space-y-5">
                    <SynologyBackupCard />

                    <Section
                        title="Local Backups & Export"
                        subtitle="Create a snapshot or export your layout and settings without any passwords or keys."
                        actions={
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={backupMut.isPending}
                                onClick={() => backupMut.mutate()}
                            >
                                <Download className="h-3.5 w-3.5" /> Create Backup
                            </Button>
                        }
                    >
                        <div className="flex flex-wrap gap-2">
                            <Button size="sm" variant="secondary" onClick={() => void handleExportBundle()}>
                                <Download className="h-3.5 w-3.5" /> Export JSON
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => setImportOpen(true)}>
                                <Upload className="h-3.5 w-3.5" /> Import JSON
                            </Button>
                            <a
                                href="/api/v1/feeds/opml"
                                download="sentinel-feeds.opml"
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                                <Download className="h-3.5 w-3.5" /> Export OPML
                            </a>
                        </div>
                    </Section>
                </div>
            )}

            {activeTab === "advanced" && (
                <div className="space-y-5">
                    <MetricStrip
                        items={[
                            { label: "Release", value: diag?.version ?? "0.1.0", hint: "single binary" },
                            {
                                label: "Database Mode",
                                value: diag?.database.journal_mode.toUpperCase() ?? "WAL",
                            },
                            { label: "Integrity Check", value: diag?.database.integrity ?? "ok" },
                            {
                                label: "Database Size",
                                value: formatBytes(diag?.database.file_size_bytes ?? 0),
                            },
                        ]}
                    />

                    <Section
                        title="Search Shortcuts & Custom Engines"
                        subtitle="Type prefix: (like ddg:, gh:, or yt:) in Global Search (⌘K) or the Search Bar to turn it into an inline chip. Use %s or {query} as the query placeholder."
                        actions={
                            <div className="flex flex-wrap items-center gap-1.5">
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => {
                                        saveSearchConfig(DEFAULT_SEARCH_ENGINES);
                                        setNotice("Reset search shortcuts to defaults.");
                                    }}
                                >
                                    <RotateCcw className="h-3.5 w-3.5" /> Reset
                                </Button>
                                <Button size="sm" variant="primary" onClick={openNewShortcut}>
                                    <Plus className="h-3.5 w-3.5" /> Add Shortcut
                                </Button>
                            </div>
                        }
                    >
                        <div className="space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3.5 py-2.5 text-xs">
                                <div className="flex items-center gap-2">
                                    <Search className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span className="font-medium text-[var(--text-primary)]">
                                        Default Search Bar Engine
                                    </span>
                                    <span className="hidden text-[var(--text-muted)] sm:inline">
                                        (used when no shortcut prefix is typed)
                                    </span>
                                </div>
                                <select
                                    value={searchConfig.default_engine}
                                    onChange={(e) =>
                                        saveSearchConfig({
                                            ...searchConfig,
                                            default_engine: e.target.value,
                                        })
                                    }
                                    className="h-8 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
                                >
                                    {searchEngines.map((eng) => (
                                        <option key={eng.prefix} value={eng.prefix}>
                                            {eng.name} ({eng.prefix}:)
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="divide-y divide-[var(--border-subtle)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)]">
                                {searchEngines.map((eng) => (
                                    <div
                                        key={eng.prefix}
                                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs hover:bg-[var(--bg-hover)]/40"
                                    >
                                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                            <span className="shrink-0 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
                                                {eng.prefix}:
                                            </span>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="font-semibold text-[var(--text-primary)]">
                                                        {eng.name}
                                                    </span>
                                                    {eng.prefix === searchConfig.default_engine && (
                                                        <Badge tone="accent">Default</Badge>
                                                    )}
                                                </div>
                                                <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                    {eng.url}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1">
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => openEditShortcut(eng)}
                                                title={`Edit ${eng.name}`}
                                            >
                                                <Pencil className="h-3.5 w-3.5" />
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                disabled={searchEngines.length <= 1}
                                                onClick={() => handleDeleteShortcut(eng.prefix)}
                                                title={`Delete ${eng.name}`}
                                            >
                                                <Trash2 className="h-3.5 w-3.5 text-[var(--status-err)]" />
                                            </Button>
                                        </div>
                                    </div>
                                ))}
                            </div>

                            {SUGGESTED_SEARCH_PRESETS.some(
                                (p) => !searchEngines.some((e) => e.prefix === p.prefix),
                            ) && (
                                <div className="space-y-1.5">
                                    <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                        Quick-add presets:
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {SUGGESTED_SEARCH_PRESETS.filter(
                                            (p) => !searchEngines.some((e) => e.prefix === p.prefix),
                                        ).map((preset) => (
                                            <button
                                                key={preset.prefix}
                                                type="button"
                                                onClick={() => handleAddPreset(preset)}
                                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/60 px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                                            >
                                                <Plus className="h-3 w-3" />
                                                <span className="font-mono text-[11px]">
                                                    {preset.prefix}:
                                                </span>
                                                <span>{preset.name}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </Section>

                    <Section title="Storage & Recovery">
                        <dl className="grid gap-2 text-xs sm:grid-cols-3">
                            <div className="flex justify-between gap-4 sm:block">
                                <dt className="text-[var(--text-muted)]">SQLite Path</dt>
                                <dd className="truncate font-mono">{diag?.database.path ?? "n/a"}</dd>
                            </div>
                            <div className="flex justify-between sm:block">
                                <dt className="text-[var(--text-muted)]">Uptime</dt>
                                <dd className="font-mono">{diag?.uptime_seconds ?? 0}s</dd>
                            </div>
                            <div className="flex justify-between sm:block">
                                <dt className="text-[var(--text-muted)]">Event Bus Subscribers</dt>
                                <dd className="font-mono">{diag?.event_bus_subscribers ?? 0}</dd>
                            </div>
                        </dl>
                    </Section>
                </div>
            )}

            <ModalDialog
                open={shortcutEditorOpen}
                size="md"
                onOpenChange={setShortcutEditorOpen}
                title={editingOrigPrefix ? `Edit Shortcut (${editingOrigPrefix}:)` : "Add Search Shortcut"}
                description="Use %s or {query} where your search term should be substituted."
                footer={
                    <>
                        <Button onClick={() => setShortcutEditorOpen(false)}>Cancel</Button>
                        <Button variant="primary" type="submit" form="search-shortcut-form">
                            Save Shortcut
                        </Button>
                    </>
                }
            >
                <form id="search-shortcut-form" onSubmit={handleSaveShortcut} className="space-y-4 text-xs">
                    {shortcutError && (
                        <div className="rounded-[var(--radius-sm)] bg-[var(--status-err-bg)] px-3 py-2 text-[var(--status-err)]">
                            {shortcutError}
                        </div>
                    )}
                    <div className="grid gap-3.5 sm:grid-cols-2">
                        <label className="block">
                            <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                                Prefix (without colon)
                            </span>
                            <input
                                autoFocus
                                value={shortcutPrefix}
                                onChange={(e) => setShortcutPrefix(e.target.value)}
                                placeholder="e.g., yt, wiki, k, nix"
                                className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 font-mono text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </label>
                        <label className="block">
                            <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                                Display Name
                            </span>
                            <input
                                value={shortcutName}
                                onChange={(e) => setShortcutName(e.target.value)}
                                placeholder="e.g., YouTube, Wikipedia"
                                className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </label>
                    </div>
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            URL Pattern (<code className="font-mono text-[var(--accent)]">%s</code> or{" "}
                            <code className="font-mono text-[var(--accent)]">{"{query}"}</code>)
                        </span>
                        <input
                            value={shortcutUrl}
                            onChange={(e) => setShortcutUrl(e.target.value)}
                            placeholder="https://www.youtube.com/results?search_query=%s"
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </label>
                    {shortcutUrl.trim().length > 8 && (
                        <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3 py-2">
                            <div className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                                Live Preview for “rust tokio”
                            </div>
                            <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-secondary)]">
                                {formatSearchUrl(shortcutUrl, "rust tokio")}
                            </div>
                        </div>
                    )}
                </form>
            </ModalDialog>

            <ModalDialog
                open={importOpen}
                size="lg"
                onOpenChange={setImportOpen}
                title="Import Sentinel Configuration Bundle"
                description="Upload or paste an exported Sentinel JSON bundle to merge workspaces, apps, feeds, themes, and preferences."
                footer={
                    <>
                        <Button onClick={() => setImportOpen(false)}>Cancel</Button>
                        <Button
                            variant="primary"
                            disabled={!bundleText.trim() || importBundleMut.isPending}
                            onClick={() => importBundleMut.mutate()}
                        >
                            Import Bundle
                        </Button>
                    </>
                }
            >
                <div className="space-y-3.5 text-xs">
                    <input
                        type="file"
                        accept=".json"
                        onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (f) setBundleText(await f.text());
                        }}
                        className="block w-full text-xs text-[var(--text-secondary)]"
                    />
                    <textarea
                        rows={10}
                        value={bundleText}
                        onChange={(e) => setBundleText(e.target.value)}
                        placeholder='{"schema_version": 1, "workspaces": [...], "apps": [...]}'
                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 font-mono text-xs"
                    />
                </div>
            </ModalDialog>
            <OnboardingWizard
                open={setupGuideOpen}
                onOpenChange={setSetupGuideOpen}
                onNavigate={(path) => {
                    void navigate({ to: path });
                }}
            />
        </div>
    );
}
