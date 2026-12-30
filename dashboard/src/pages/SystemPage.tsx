import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
    Activity,
    Bot,
    ChevronDown,
    ChevronRight,
    Cpu,
    Download,
    Pencil,
    Plug,
    Plus,
    RotateCcw,
    Search,
    ShieldCheck,
    Sparkles,
    Trash2,
    Upload,
} from "lucide-react";
import { api, type SentinelConfigBundle } from "../api/client";
import { AccessFirewallPanel } from "../components/AccessFirewallPanel";
import { Badge, Button, MetricStrip, ModalDialog, Section, formatBytes } from "../components/ui";
import { GuestPortalAdminCard } from "../components/GuestPortalAdminCard";
import { HomelabPulseAndOpsCard } from "../components/HomelabPulseAndOpsCard";
import { HouseholdPresenceCard } from "../components/HouseholdPresenceCard";
import { HouseholdUsersCard } from "../components/HouseholdUsersCard";
import { IosShortcutsHub } from "../components/IosShortcutsHub";
import { LinkedDevicesPanel } from "../components/LinkedDevicesPanel";
import { OnboardingWizard } from "../components/OnboardingWizard";
import { PwaAppCard } from "../components/PwaManager";
import { RolesManagerCard } from "../components/RolesManagerCard";
import { ServerUpdateCard } from "../components/ServerUpdateCard";
import { SynologyBackupCard } from "../components/SynologyBackupCard";
import { SystemArchitectureDiagram } from "../components/SystemArchitectureDiagram";
import { SystemWatchdogCard } from "../components/SystemWatchdogCard";
import {
    DEFAULT_SEARCH_ENGINES,
    SUGGESTED_SEARCH_PRESETS,
    formatSearchUrl,
    normalizePrefix,
    useSearchEngines,
    type SearchEngineShortcut,
} from "../search/searchEngines";

function formatUptime(totalSeconds: number): string {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 60) {
        return `${Math.max(0, Math.floor(totalSeconds))}s`;
    }
    const days = Math.floor(totalSeconds / 86_400);
    const hours = Math.floor((totalSeconds % 86_400) / 3_600);
    const mins = Math.floor((totalSeconds % 3_600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
}

export function SystemPage() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { config: searchConfig, engines: searchEngines, save: saveSearchConfig } = useSearchEngines();
    const { data: diag } = useQuery({
        queryKey: ["system-diagnostics"],
        queryFn: api.systemDiagnostics,
    });
    const { data: pendingMatrix } = useQuery({
        queryKey: ["access-matrix"],
        queryFn: api.getAccessMatrix,
        staleTime: 20_000,
    });
    const pendingAccessCount =
        (pendingMatrix?.pending_requests_count ?? 0) + (pendingMatrix?.pending_devices_count ?? 0);
    const [activeTab, setActiveTab] = useState<
        "household" | "firewall" | "mobile" | "notifications" | "guest" | "backups" | "system"
    >(() => {
        if (typeof window === "undefined") return "household";
        const t = new URLSearchParams(window.location.search).get("tab");
        if (
            t === "household" ||
            t === "firewall" ||
            t === "mobile" ||
            t === "notifications" ||
            t === "guest" ||
            t === "backups" ||
            t === "system"
        ) {
            return t;
        }
        return "household";
    });
    const [rolesOpen, setRolesOpen] = useState(false);
    const [serverDetailsOpen, setServerDetailsOpen] = useState(false);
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

    return (
        <div className="w-full min-w-0 space-y-5 pb-8">
            {/* Clean Native Settings Header + Segmented Tabs */}
            <div className="flex min-w-0 flex-col gap-3 md:pb-1 xl:flex-row xl:items-center xl:justify-between">
                <div className="flex shrink-0 items-center gap-3">
                    <h1 className="hidden text-[24px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                        Settings
                    </h1>
                    <Button size="sm" variant="secondary" onClick={() => setSetupGuideOpen(true)}>
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Setup Guide
                    </Button>
                </div>

                <div
                    role="tablist"
                    aria-label="Settings sections"
                    className="grid max-w-full min-w-0 grid-cols-2 gap-1 rounded-2xl bg-[var(--bg-subtle)] p-1 sm:flex sm:flex-wrap sm:items-center"
                >
                    {(
                        [
                            { id: "household", label: "Household" },
                            { id: "firewall", label: "Access & Firewall" },
                            { id: "mobile", label: "Mobile & iOS" },
                            { id: "notifications", label: "Alerts & App" },
                            { id: "guest", label: "Guest Portal" },
                            { id: "backups", label: "Backups & NAS" },
                            { id: "system", label: "System" },
                        ] as const
                    ).map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={activeTab === tab.id}
                            onClick={() => setActiveTab(tab.id)}
                            className={`inline-flex min-h-[44px] sm:min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold whitespace-nowrap transition active:scale-[0.98] sm:justify-start sm:px-3.5 ${
                                tab.id === "system" ? "col-span-2 sm:col-span-1" : ""
                            } ${
                                activeTab === tab.id
                                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <span>{tab.label}</span>
                            {tab.id === "firewall" && pendingAccessCount > 0 && (
                                <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[10px] font-bold text-[var(--accent-fg)]">
                                    {pendingAccessCount}
                                </span>
                            )}
                        </button>
                    ))}
                </div>
            </div>

            {notice && (
                <div className="rounded-2xl bg-[var(--status-ok-bg)] px-4 py-2.5 text-[13px] text-[var(--status-ok)]">
                    {notice}
                </div>
            )}

            {activeTab === "firewall" && <AccessFirewallPanel />}

            {activeTab === "mobile" && <IosShortcutsHub />}

            {activeTab === "household" && (
                <div className="space-y-5">
                    <LinkedDevicesPanel showHouseholdToggle />
                    <HouseholdUsersCard />
                    <HouseholdPresenceCard />
                    <section className="sentinel-surface-card overflow-hidden rounded-2xl">
                        <button
                            type="button"
                            onClick={() => setRolesOpen((o) => !o)}
                            className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left sm:px-5"
                        >
                            <div>
                                <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                                    Roles &amp; Access Permissions
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                    Customize what Admins, Members, and Guests can see or control
                                </div>
                            </div>
                            <ChevronDown
                                className={`h-4.5 w-4.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                                    rolesOpen ? "rotate-180" : ""
                                }`}
                            />
                        </button>
                        {rolesOpen && (
                            <div className="border-t border-[var(--border-subtle)] p-4 sm:p-5">
                                <RolesManagerCard />
                            </div>
                        )}
                    </section>
                </div>
            )}

            {activeTab === "notifications" && <PwaAppCard />}

            {activeTab === "guest" && <GuestPortalAdminCard />}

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

            {activeTab === "system" && (
                <div className="space-y-5">
                    <MetricStrip
                        items={[
                            {
                                label: "Uptime",
                                value: formatUptime(diag?.uptime_seconds ?? 0),
                                hint: `v${diag?.version ?? "0.1.0"}`,
                            },
                            {
                                label: "Database",
                                value: formatBytes(diag?.database.file_size_bytes ?? 0),
                                hint: `${diag?.database.journal_mode.toUpperCase() ?? "WAL"} · ${diag?.database.integrity ?? "ok"}`,
                            },
                            {
                                label: "Live Clients",
                                value: diag?.event_bus_subscribers ?? 0,
                                hint: "event stream",
                            },
                            {
                                label: "Integrations",
                                value: `${diag?.integrations_healthy ?? 0}/${diag?.integrations_total ?? 0}`,
                                hint: "healthy",
                            },
                        ]}
                    />

                    <ServerUpdateCard />

                    <SystemWatchdogCard />

                    <HomelabPulseAndOpsCard />

                    <SystemArchitectureDiagram />

                    <Section
                        title="System Tools"
                        subtitle="Manage hubs, AI agents, device security, and server diagnostics."
                    >
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            {(
                                [
                                    {
                                        to: "/integrations",
                                        label: "Integrations",
                                        desc: "Smart home hubs, bridges & local auto-discovery",
                                        icon: Plug,
                                    },
                                    {
                                        to: "/ai-api",
                                        label: "AI & API",
                                        desc: "MCP agent setup, API tokens & commands",
                                        icon: Bot,
                                    },
                                    {
                                        to: "/trust",
                                        label: "Security & Access",
                                        desc: "Device quarantine, vault & local ports",
                                        icon: ShieldCheck,
                                    },
                                    {
                                        to: "/runtime",
                                        label: "System Health",
                                        desc: "Live connections, latency & background workers",
                                        icon: Cpu,
                                    },
                                    {
                                        to: "/activity",
                                        label: "Activity Log",
                                        desc: "Recent events, detections & command history",
                                        icon: Activity,
                                    },
                                ] as const
                            ).map((item) => {
                                const Icon = item.icon;
                                return (
                                    <Link
                                        key={item.to}
                                        to={item.to}
                                        className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-3 transition hover:border-[var(--accent)] hover:bg-[var(--bg-subtle)]/70"
                                    >
                                        <div className="flex min-w-0 items-center gap-3">
                                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                                <Icon className="h-4 w-4" />
                                            </span>
                                            <div className="min-w-0">
                                                <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                    {item.label}
                                                </div>
                                                <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                                    {item.desc}
                                                </div>
                                            </div>
                                        </div>
                                        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                    </Link>
                                );
                            })}
                        </div>
                    </Section>

                    <Section
                        title="Search Shortcuts"
                        subtitle="Type a prefix like ddg: or gh: in Global Search to jump straight to that engine."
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

                    <section className="sentinel-surface-card overflow-hidden rounded-2xl">
                        <button
                            type="button"
                            onClick={() => setServerDetailsOpen((o) => !o)}
                            className="flex min-h-[50px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left sm:px-5"
                        >
                            <div>
                                <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                    Server Storage Details
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                    SQLite file path and runtime internals
                                </div>
                            </div>
                            <ChevronDown
                                className={`h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${
                                    serverDetailsOpen ? "rotate-180" : ""
                                }`}
                            />
                        </button>
                        {serverDetailsOpen && (
                            <dl className="grid gap-3 border-t border-[var(--border-subtle)] p-4 text-xs sm:grid-cols-3 sm:px-5">
                                <div className="sm:col-span-2">
                                    <dt className="text-[var(--text-muted)]">SQLite Path</dt>
                                    <dd className="mt-0.5 break-all font-mono text-[var(--text-primary)]">
                                        {diag?.database.path ?? "n/a"}
                                    </dd>
                                </div>
                                <div>
                                    <dt className="text-[var(--text-muted)]">Event Bus Subscribers</dt>
                                    <dd className="mt-0.5 font-mono text-[var(--text-primary)]">
                                        {diag?.event_bus_subscribers ?? 0}
                                    </dd>
                                </div>
                            </dl>
                        )}
                    </section>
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
